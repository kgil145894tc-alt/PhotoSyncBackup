const { configureStagingBuild } = require('./scripts/staging-build-config.cjs');

module.exports = ({ config }) => configureStagingBuild(config, process.env);
