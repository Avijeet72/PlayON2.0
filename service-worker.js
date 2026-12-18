'use strict';
const CACHE_NAME = 'playon-web-stage7-v2';
const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './script.js',
  './remote.html',
  './manifest.webmanifest',
  './icons/playon-192.png',
  './icons/playon-512.png',
  './icons/playon-channel-logo.jpg'
];
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(APP_SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key.startsWith('playon-web-') && key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).then(async response => {
      if (response && response.ok) await (await caches.open(CACHE_NAME)).put(request, response.clone());
      return response;
    }).catch(async () => (await caches.match(request)) || (await caches.match('./index.html'))));
    return;
  }
  if (APP_SHELL.some(path => new URL(path, self.location.href).pathname === url.pathname)) {
    event.respondWith(caches.match(request).then(async cached => {
      if (cached) return cached;
      const response = await fetch(request);
      if (response && response.ok) await (await caches.open(CACHE_NAME)).put(request, response.clone());
      return response;
    }));
  }
});
