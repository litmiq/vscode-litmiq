'use strict';
const path = require('path');
const { runTests } = require('@vscode/test-electron');
runTests({
  extensionDevelopmentPath: path.resolve(__dirname, '../..'),
  extensionTestsPath: path.resolve(__dirname, 'suite.js'),
  version: process.env.VSCODE_VERSION || 'stable',
  launchArgs: [path.resolve(__dirname, 'workspace'), '--disable-extensions', '--disable-workspace-trust'],
}).catch((e) => { console.error(e); process.exit(1); });
