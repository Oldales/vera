// Runs before the first paint: an iPhone or iPad gets the steps, anything else gets a code to scan.
// An iPad calls itself a Mac, but a Mac has no touchscreen. Without JavaScript the CSS goes by the mouse.
{
  const agent = navigator.userAgent;
  const apple = /iPhone|iPad|iPod/.test(agent) || (/Macintosh/.test(agent) && navigator.maxTouchPoints > 1);
  document.documentElement.className = apple ? 'device' : 'computer';
}
