// One round trip through the event loop's task queue: the page's progress line and Cancel button get their turn
// during long work. (A timer would be clamped to a second in a hidden tab.)
export function yieldNow() {
  return new Promise(resolve => {
    const {port1, port2} = new MessageChannel();
    port1.onmessage = () => { port1.close(); resolve(); };
    port2.postMessage(0);
  });
}
