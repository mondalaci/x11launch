'use strict';

const bar = document.getElementById('bar');

let pending = null;

function reportSize() {
  pending = null;
  const rect = bar.getBoundingClientRect();
  window.hints.reportSize({
    width: Math.ceil(rect.width),
    height: Math.ceil(rect.height),
  });
}

function scheduleReport() {
  if (pending !== null) return;
  pending = requestAnimationFrame(reportSize);
}

window.hints.onSetText((text) => {
  bar.textContent = text;
  scheduleReport();
});

document.fonts.ready.then(scheduleReport);
scheduleReport();
