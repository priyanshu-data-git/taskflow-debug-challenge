
const { Project } = require('../models');
const { notFound, forbidden, asyncHandler, isValidId } = require('../utils/http');

const loadProject = asyncHandler(async (req, _res, next) => {
  const { projectId } = req.params;

  if (!isValidId(projectId)) throw notFound('Project not found');

  const project = await Project.findById(projectId);

  if (!project) throw notFound('Project not found');

  const membership = project.findMember(req.user._id);

  if (!membership) throw notFound('Project not found');

  req.project = project;
  req.membership = membership;

  next();
});

const requireProjectRole = (...roles) =>
  function projectRoleGuard(req, _res, next) {
    if (!roles.includes(req.membership.role)) {
      return next(forbidden(`Requires project role: ${roles.join(' or ')}`));
    }

    return next();
  };

module.exports = { loadProject, requireProjectRole };
