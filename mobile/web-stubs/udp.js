// Web stub for react-native-udp: browsers cannot do raw UDP broadcast.
// Radio code paths check Platform.OS before touching this.
function unavailable() {
  throw new Error('UDP sockets are not available in the web version.');
}
export default { createSocket: unavailable };
