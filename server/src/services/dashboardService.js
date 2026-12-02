const mongoose = require('mongoose');
const { Task, User } = require('../models');

const DAY_MS = 24 * 60 * 60 * 1000;
const TREND_DAYS = 7;

function startOfUtcDay(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function toDayKey(date) {
  return date.toISOString().slice(0, 10);
}

function countFrom(facet) {
  return facet && facet[0] ? facet[0].count : 0;
}

function toMap(groups, keys) {
  const map = Object.fromEntries(keys.map((k) => [k, 0]));
  for (const g of groups || []) if (g._id in map) map[g._id] = g.count;
  return map;
}

/**
 * Project dashboard analytics.
 * All day boundaries are UTC. The completion trend covers the last 7 calendar
 * days including today (oldest first).
 */
async function getProjectDashboard(projectId, now = new Date()) {
  const trendStart = new Date(startOfUtcDay(now).getTime() - (TREND_DAYS - 1) * DAY_MS);
  const weekAhead = new Date(now.getTime() + 7 * DAY_MS);

  const [result] = await Task.aggregate([
    { $match: { project: new mongoose.Types.ObjectId(projectId) } },
    {
      $facet: {
        total: [{ $count: 'count' }],
        byStatus: [{ $group: { _id: '$status', count: { $sum: 1 } } }],
        byPriority: [{ $group: { _id: '$priority', count: { $sum: 1 } } }],
        overdue: [{ $match: { dueDate: { $ne: null, $lt: now } } }, { $count: 'count' }],
        dueThisWeek: [
          { $match: { status: { $ne: 'done' }, dueDate: { $gte: now, $lte: weekAhead } } },
          { $count: 'count' },
        ],
        completedTrend: [
          { $match: { status: 'done', completedAt: { $gte: trendStart } } },
          {
            $group: {
              _id: { $dateToString: { format: '%Y-%m-%d', date: '$completedAt', timezone: 'UTC' } },
              count: { $sum: 1 },
            },
          },
        ],
        workload: [
          { $match: { status: { $ne: 'done' }, assignee: { $ne: null } } },
          { $group: { _id: '$assignee', open: { $sum: 1 } } },
          { $sort: { open: -1, _id: 1 } },
          { $limit: 8 },
        ],
      },
    },
  ]);

  const byStatus = toMap(result.byStatus, Task.STATUSES);
  const byPriority = toMap(result.byPriority, Task.PRIORITIES);
  const total = countFrom(result.total);
  const completed = byStatus.done;

  const trendMap = new Map((result.completedTrend || []).map((t) => [t._id, t.count]));
  const today = startOfUtcDay(now);
  const completedTrend = [];
  for (let i = TREND_DAYS - 1; i >= 0; i -= 1) {
    const key = toDayKey(new Date(today.getTime() - i * DAY_MS));
    completedTrend.push({ date: key, count: trendMap.get(key) || 0 });
  }

  const users = await User.find({ _id: { $in: result.workload.map((w) => w._id) } }).select('name email avatarColor');
  const userById = new Map(users.map((u) => [String(u._id), u]));
  const workload = result.workload.map((w) => ({
    user: User.toSummary(userById.get(String(w._id)) || w._id),
    open: w.open,
  }));

  return {
    summary: {
      total,
      completed,
      open: total - completed,
      overdue: countFrom(result.overdue),
      dueThisWeek: countFrom(result.dueThisWeek),
      completionRate: total ? Math.round((completed / total) * 100) : 0,
    },
    byStatus,
    byPriority,
    completedTrend,
    workload,
    generatedAt: now.toISOString(),
  };
}

module.exports = { getProjectDashboard, startOfUtcDay, toDayKey };
