const { Task } = require('../models');
const taskService = require('../services/taskService');
const { recordActivity, taskActivityContext } = require('../services/activityService');
const { asyncHandler, pick, notFound, isValidId } = require('../utils/http');

const { toTaskDTO, USER_SUMMARY_FIELDS } = taskService;

async function populateTask(task) {
  await task.populate([
    { path: 'assignee', select: USER_SUMMARY_FIELDS },
    { path: 'reporter', select: USER_SUMMARY_FIELDS },
  ]);
  return task;
}

const listTasks = asyncHandler(async (req, res) => {
  const result = await taskService.listTasks(req.project, req.query, req.user._id);
  res.json(result);
});

const createTask = asyncHandler(async (req, res) => {
  const data = taskService.normaliseTaskInput(
    pick(req.body, ['title', 'description', 'status', 'priority', 'assignee', 'dueDate', 'labels'])
  );
  taskService.validateAssignee(req.project, data.assignee);

  const task = new Task({
    ...data,
    project: req.project._id,
    reporter: req.user._id,
    completedAt: data.status === 'done' ? new Date() : null,
  });
  await task.validate();
  await task.save();
  await recordActivity({ ...taskActivityContext(task), actor: req.user._id, action: 'task.created' });
  await populateTask(task);
  res.status(201).json({ task: toTaskDTO(task) });
});

const getTask = asyncHandler(async (req, res) => {
  const { taskId } = req.params;
  if (!isValidId(taskId)) throw notFound('Task not found');
  const task = await Task.findOne({ _id: taskId, project: req.project._id });
  if (!task) throw notFound('Task not found');
  await populateTask(task);
  res.json({ task: toTaskDTO(task) });
});

const updateTask = asyncHandler(async (req, res) => {
  const task = await taskService.updateTask({
    project: req.project,
    taskId: req.params.taskId,
    actor: req.user,
    body: req.body,
  });
  await populateTask(task);
  res.json({ task: toTaskDTO(task) });
});

const deleteTask = asyncHandler(async (req, res) => {
  const task = await taskService.findTask(req.params.taskId);
  await task.deleteOne();
  await recordActivity({ ...taskActivityContext(task), actor: req.user._id, action: 'task.deleted' });
  res.status(204).end();
});

module.exports = { listTasks, createTask, getTask, updateTask, deleteTask };
