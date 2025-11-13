
document.addEventListener('DOMContentLoaded', () => {
  const grid = document.getElementById('seat-grid');
  const hidden = document.getElementById('seat_numbers');
  if (!grid || !hidden) return;

  const rows = 8;
  const cols = 4;
  const selected = new Set();

  function seatId(r, c) {
    const rowNumber = r + 1;
    const letter = String.fromCharCode('A'.charCodeAt(0) + c);
    return rowNumber + letter;
  }

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const id = seatId(r, c);
      const div = document.createElement('div');
      div.className = 'seat';
      div.textContent = id;
      div.dataset.id = id;
      div.addEventListener('click', () => {
        if (selected.has(id)) {
          selected.delete(id);
          div.classList.remove('selected');
        } else {
          selected.add(id);
          div.classList.add('selected');
        }
        hidden.value = Array.from(selected).join(',');
      });
      grid.appendChild(div);
    }
  }
});
