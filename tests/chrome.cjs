const { accessSync, constants, statSync } = require('node:fs');
const { join } = require('node:path');

const windowsChrome = 'Google/Chrome/Application/chrome.exe';
const defaultPaths = process.platform === 'win32'
  ? [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA]
    .filter(Boolean).map(root => join(root, windowsChrome))
  : process.platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome']
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable'];
const chromePath = (process.env.CHROME_PATH ? [process.env.CHROME_PATH] : defaultPaths).find(file => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
});
const chromeSkip = !chromePath && 'Google Chrome is unavailable. Set CHROME_PATH to an installed Chrome executable.';

module.exports = { chromePath, chromeSkip };
