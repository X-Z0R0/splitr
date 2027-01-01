// Web stub for react-native-tcp-socket: browsers cannot open raw TCP
// sockets. Radio code paths check Platform.OS before touching this.
function unavailable() {
  throw new Error('TCP sockets are not available in the web version.');
}
export default { createServer: unavailable, connect: unavailable };
