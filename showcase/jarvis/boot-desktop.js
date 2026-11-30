// Starts the overlay on its stage and warms up the fonts replies are drawn in. A file, not an inline <script>, so the
// page's Content-Security-Policy (tauri.conf.json) can allow scripts from the app's own files only.
Jarvis.bootDesktop(document.getElementById('stage'));
document.fonts.load('500 13px "Martian Mono"');
document.fonts.load('500 13px "Jarvis Arabic"', 'م');
document.fonts.load('500 13px "Jarvis Arabic RTL"', 'م ');
document.fonts.load('800 16px "Doto"');
