const app = require("./src/app");

if (require.main === module) {
  const { startServer } = require("./src/server");
  startServer();
}

module.exports = app;
