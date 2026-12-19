// Stop the local server after the last workshop tab has been closed for five minutes.
function keepOpen() {
  fetch('./api/desktop/ping', {cache:'no-store'}).catch(()=>{});
}
keepOpen();
setInterval(keepOpen, 30000);
window.addEventListener('pageshow',keepOpen);
document.addEventListener('visibilitychange',keepOpen);
