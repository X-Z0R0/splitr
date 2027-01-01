const { getDefaultConfig } = require('expo/metro-config');
const path = require('node:path');

const config = getDefaultConfig(__dirname);

// Native-only modules that browsers cannot run (raw TCP/UDP sockets,
// native Google sign-in). On web, resolve them to small stubs; the app
// code guards every use with Platform.OS checks.
const WEB_STUBS = {
  'react-native-tcp-socket': 'tcp-socket.js',
  'react-native-udp': 'udp.js',
  '@react-native-google-signin/google-signin': 'google-signin.js',
};

const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && WEB_STUBS[moduleName]) {
    return {
      type: 'sourceFile',
      filePath: path.join(__dirname, 'web-stubs', WEB_STUBS[moduleName]),
    };
  }
  if (defaultResolveRequest) {
    return defaultResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
