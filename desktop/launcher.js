const form = document.querySelector('form');
const button = form.querySelector('button');
const error = document.querySelector('#office-error');

form.addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  button.textContent = 'Connecting…';
  error.hidden = true;
  try {
    const result = await window.finagentOffice.join(
      document.querySelector('#office-address').value.trim(),
      document.querySelector('#office-pin').value.trim(),
    );
    if (result.ok) return;
    error.textContent = result.error;
  } catch {
    error.textContent = 'Could not connect. Try opening the launcher again.';
  }
  error.hidden = false;
  button.disabled = false;
  button.textContent = 'Connect to office';
});
