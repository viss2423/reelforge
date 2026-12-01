// Apply the saved theme before first paint so there is no flash or layout shift. A separate
// (blocking, same-origin) file because the server's CSP forbids inline scripts. With no saved
// choice the app follows the system ('Auto').
try {
  var t = localStorage.getItem('rf.theme')
  if (t === 'light' || (t !== 'dark' && matchMedia('(prefers-color-scheme: light)').matches)) {
    document.documentElement.dataset.theme = 'light'
    document.querySelector('meta[name="theme-color"]').setAttribute('content', '#f7f7f8')
  }
} catch {
  // Storage blocked (private mode): keep the dark theme.
}
