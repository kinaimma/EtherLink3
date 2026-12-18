// Timers for the page while it's hidden (the game in front, the window minimised): Edge and Chrome hold a hidden
// page's own timers back to once a minute after five minutes, which stalled the picture drawing behind the game.
// Timers in a worker aren't held back. core.js's nap() asks here; each message is {id, ms}, answered with the id.
onmessage = (e) => { const {id, ms} = e.data; setTimeout(() => postMessage(id), ms); };
