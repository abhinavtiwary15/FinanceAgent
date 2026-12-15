module.exports = {
  mode: 'rules',
  readiness: () => ({ reachable: true, status: 'ready' }),
  draft: content => content.template,
};
