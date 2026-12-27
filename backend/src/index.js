const config = require('./config');
const { createApp } = require('./app');

config.assertConfig();
const app = createApp();

app.listen(config.port, () => {
  console.log(`Splitr API listening on port ${config.port}`);
});
