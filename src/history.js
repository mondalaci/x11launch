'use strict';

// In-memory query history with a cursor that steps through past submissions
// and back to the draft the user was typing.

const DEFAULT_MAX = 1000;

class QueryHistory {
  constructor(max = DEFAULT_MAX) {
    this.max = max;
    this.entries = [];
    this.cursor = 0;
    this.draft = '';
  }

  record(text) {
    if (!text || !text.trim()) return;
    if (this.entries.length > 0 && this.entries[this.entries.length - 1] === text) {
      return;
    }
    this.entries.push(text);
    if (this.entries.length > this.max) {
      this.entries.splice(0, this.entries.length - this.max);
    }
  }

  resetNavigation() {
    this.cursor = this.entries.length;
    this.draft = '';
  }

  /** Previous query, or null when there is nothing to replace. */
  prev(currentText) {
    if (this.entries.length === 0) return null;
    if (this.cursor >= this.entries.length) this.draft = currentText;
    if (this.cursor > 0) this.cursor -= 1;
    return this.entries[this.cursor];
  }

  /** Next query (eventually the draft), or null when already at the draft slot. */
  next() {
    if (this.entries.length === 0) return null;
    if (this.cursor >= this.entries.length) return null;
    this.cursor += 1;
    if (this.cursor >= this.entries.length) return this.draft;
    return this.entries[this.cursor];
  }
}

module.exports = { QueryHistory };
