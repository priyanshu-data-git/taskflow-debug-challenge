
const mongoose = require('mongoose');
const config = require('../config/env');
const { Task, User } = require('../models');
const { badRequest, notFound, conflict, isValidId, pick } = require('../utils/http');
const { escapeRegex } = require('../utils/http');
const { diffFields, recordActivity, taskActivityContext } = require('./activityService');

const SORTABLE_FIELDS = ['createdAt', 'updatedAt', 'dueDate', 'title'];
const UPDATABLE_FIELDS = ['title', 'description', 'status', 'priority', 'assignee', 'dueDate', 'labels'];
const USER_SUMMARY_FIELDS = 'name email avatarColor';

/* ------------------------------------------------------------------ */
/* Serialisation                                                       */
/* ------------------------------------------------------------------ */

function toTaskDTO(task) {
  const obj = typeof task.toObject === 'function' ? task.toObject({ depopulate: false }) : task;
  return {
    id: String(obj._id),
    project: String(obj.project?._id || obj.project),
    title: obj.title,
    description: obj.description || '',
    status: obj.status,
    priority: obj.priority,
    assignee: User.toSummary(obj.assignee),
    reporter: User.toSummary(obj.reporter),
    dueDate: obj.dueDate || null,
    completedAt: obj.completedAt || null,
    labels: obj.labels || [],
    version: obj.version ?? 0,
    createdAt: obj.createdAt,
    updatedAt: obj.updatedAt,
  };
}

/* ------------------------------------------------------------------ */
/* Query parsing                                                       */
/* ------------------------------------------------------------------ */

function parseList(raw, allowed, field) {
  const values = String(raw)
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
  const invalid = values.filter((v) => !allowed.includes(v));
  if (invalid.length) {
    throw badRequest(`Invalid ${field} filter`, [{ field, message: `Allowed values: ${allowed.join(', ')}` }]);
  }
  return values;
}

function parsePagination(query) {
  const page = Number.parseInt(query.page, 10);
  const limit = Number.parseInt(query.limit, 10);
  return {
    page: Number.isInteger(page) && page > 0 ? page : 1,
    limit:
      Number.isInteger(limit) && limit > 0
        ? Math.min(limit, config.pagination.maxLimit)
        : config.pagination.defaultLimit,
  };
}

function parseSort(raw) {
  const value = typeof raw === 'string' && raw ? raw : '-createdAt';
  const direction = value.startsWith('-') ? -1 : 1;
  const field = value.replace(/^-/, '');
  if (!SORTABLE_FIELDS.includes(field)) {
    throw badRequest('Invalid sort field', [{ field: 'sort', message: `Allowed: ${SORTABLE_FIELDS.join(', ')}` }]);
  }
  return { [field]: direction, _id: direction };
}

/**
 * Build the MongoDB filter for the task list from query-string filters.
 * Supported: status, priority (comma separated), assignee (id | "me" | "unassigned"), q (text search).
 */
function buildTaskFilter(projectId, query, currentUserId) {
  const filter = { project: projectId };
  const conditions = [];

  if (query.status) {
    conditions.push({ status: { $in: parseList(query.status, Task.STATUSES, 'status') } });
  }
  if (query.priority) {
    conditions.push({ priority: { $in: parseList(query.priority, Task.PRIORITIES, 'priority') } });
  }
  if (query.assignee) {
    if (query.assignee === 'unassigned') {
      conditions.push({ assignee: null });
    } else if (query.assignee === 'me') {
      conditions.push({ assignee: new mongoose.Types.ObjectId(String(currentUserId)) });
    } else if (isValidId(query.assignee)) {
      conditions.push({ assignee: new mongoose.Types.ObjectId(query.assignee) });
    } else {
      throw badRequest('Invalid assignee filter', [{ field: 'assignee', message: 'Must be an id, "me" or "unassigned"' }]);
    }
  }
  if (typeof query.q === 'string' && query.q.trim()) {
    const pattern = new RegExp(escapeRegex(query.q.trim().slice(0, 100)), 'i');
    conditions.push({ $or: [{ title: pattern }, { description: pattern }] });
  }

  if (conditions.length) filter.$or = conditions;
  return filter;
}

/* ------------------------------------------------------------------ */
/* Listing                                                             */
/* ------------------------------------------------------------------ */

async function listTasks(project, query, currentUserId) {
  const filter = buildTaskFilter(project._id, query, currentUserId);
  const sort = parseSort(query.sort);
  const { page, limit } = parsePagination(query);

  const [total, rows] = await Promise.all([
    Task.countDocuments(filter),
    Task.aggregate([
      { $match: filter },
      { $sort: sort },
      { $skip: (page - 1) * limit },
      { $limit: limit },
      {
        $lookup: {
          from: 'users',
          localField: 'assignee',
          foreignField: '_id',
          as: 'assignee',
          pipeline: [{ $project: { name: 1, email: 1, avatarColor: 1 } }],
        },
      },
      {
        $unwind: {
          path: '$assignee',
          preserveNullAndEmptyArrays: true,
        },
      },
      {
        $lookup: {
          from: 'users',
          localField: 'reporter',
          foreignField: '_id',
          as: 'reporter',
          pipeline: [{ $project: { name: 1, email: 1, avatarColor: 1 } }],
        },
      },
      {
        $unwind: {
          path: '$reporter',
          preserveNullAndEmptyArrays: true,
        },
      },
    ]),
  ]);

  const totalPages = Math.ceil(total / limit);

  return {
    data: rows.map(toTaskDTO),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNextPage: page < totalPages,
      hasPrevPage: page > 1,
    },
  };
}

/* ------------------------------------------------------------------ */
/* Lookups & validation                                                */
/* ------------------------------------------------------------------ */

async function findTask(taskId) {
  if (!isValidId(taskId)) throw notFound('Task not found');
  const task = await Task.findById(taskId);
  if (!task) throw notFound('Task not found');
  return task;
}

/** The assignee of a task must be a member of the task's project. */
function validateAssignee(project, assigneeId) {
  if (assigneeId === undefined || assigneeId === null || assigneeId === '') return;
  if (!project.findMember(assigneeId)) {
    throw badRequest('Assignee must be a member of this project', [
      { field: 'assignee', message: 'User is not a member of this project' },
    ]);
  }
}

async function ensureUserExists(userId) {
  if (userId === undefined || userId === null || userId === '') return;
  const exists = await User.exists({ _id: userId });
  if (!exists) throw badRequest('Assignee not found', [{ field: 'assignee', message: 'User does not exist' }]);
  }

function normaliseTaskInput(input) {
  const data = { ...input };
  if ('assignee' in data && (data.assignee === '' || data.assignee === undefined)) data.assignee = null;
  if ('dueDate' in data) data.dueDate = data.dueDate ? new Date(data.dueDate) : null;
  if ('labels' in data && Array.isArray(data.labels)) {
    data.labels = [...new Set(data.labels.map((l) => l.trim()).filter(Boolean))];
  }
  if (typeof data.title === 'string') data.title = data.title.trim();
  return data;
}

/** Keep `completedAt` consistent with status transitions. */
function applyStatusTransition(updates, currentStatus) {
  if (!('status' in updates) || updates.status === currentStatus) return updates;
  if (updates.status === 'done') return { ...updates, completedAt: new Date() };
  if (currentStatus === 'done') return { ...updates, completedAt: null };
  return updates;
}

/* ------------------------------------------------------------------ */
/* Mutations                                                           */
/* ------------------------------------------------------------------ */

/**
 * Update a task with optimistic concurrency control.
 * The client must send the `version` it last read; a mismatch yields 409.
 */

async function updateTask({ project, taskId, actor, body }) {
  const task = await findTask(taskId);
  const { version } = body;

  if (!Number.isInteger(version)) {
    throw badRequest('version is required', [
      { field: 'version', message: 'Send the version you last read' },
    ]);
  }

  if (version !== task.version) {
    throw conflict(
      'This task was changed by someone else. Reload it and try again.',
      'VERSION_CONFLICT',
      { currentVersion: task.version }
    );
  }

  let updates = normaliseTaskInput(pick(body, UPDATABLE_FIELDS));

  if ('assignee' in updates) {
    await ensureUserExists(updates.assignee);
    validateAssignee(project, updates.assignee);
  }

  updates = applyStatusTransition(updates, task.status);

  const before = task;
  task.set(updates);
  task.version += 1;
  await task.save();

  const changes = diffFields(
    before,
    task,
    Object.keys(updates).filter((f) => f !== 'completedAt')
  );

  await recordActivity({
    actor: actor._id,
    action: 'task.updated',
    changes,
    ...taskActivityContext(task),
  });

  return task;
}

module.exports = {
  SORTABLE_FIELDS,
  UPDATABLE_FIELDS,
  USER_SUMMARY_FIELDS,
  toTaskDTO,
  parseList,
  parsePagination,
  buildTaskFilter,
  listTasks,
  findTask,
  validateAssignee,
  ensureUserExists,
  normaliseTaskInput,
  applyStatusTransition,
  updateTask,
};
