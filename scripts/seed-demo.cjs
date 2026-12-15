const { seedDemoWorkspace } = require('../server/services/seed-demo');

seedDemoWorkspace({ force: process.argv.includes('--force') })
  .then(result => {
    console.log('Seeded public-demo workspace:', JSON.stringify(result));
  })
  .catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
