// One undo history for every edit: snapshots of the editable state (the
// document and the caption fixes, as JSON text). Pure: no DOM.
export class History {
  constructor(limit = 200) { this.limit = limit; this.past = []; this.future = []; }
  // Before a change: the state the change replaces.
  record(snapshot) {
    this.past.push(snapshot);
    if (this.past.length > this.limit) this.past.shift();
    this.future = [];
  }
  undo(current) {
    if (!this.past.length) return null;
    this.future.push(current);
    return this.past.pop();
  }
  redo(current) {
    if (!this.future.length) return null;
    this.past.push(current);
    return this.future.pop();
  }
  clear() { this.past = []; this.future = []; }
}
