/* Andtrinx Sentinel service worker — Web Push notifications only.
 * No caching, no offline shell, no background sync: it exists so the device can receive
 * "watched token or wallet changed" notifications when the Sentinel page is closed.
 * Payload: JSON { title, body, alertId, at, traceId, url }. Not an audit or safety verdict. */
"use strict";

self.addEventListener("install", function () {
  self.skipWaiting();
});

self.addEventListener("activate", function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", function (event) {
  var data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { title: "Sentinel watch", body: event.data ? event.data.text() : "" };
  }
  var title = (data && data.title) || "Sentinel watch";
  var options = {
    body: (data && data.body) || "A watched token or wallet changed.",
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: data && data.alertId ? "sentinel-alert-" + data.alertId : (data && data.test ? "sentinel-test" : "sentinel-alert"),
    data: { url: (data && data.url) || "/#watch", at: (data && data.at) || null }
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", function (event) {
  event.notification.close();
  var target = (event.notification.data && event.notification.data.url) || "/#watch";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        var client = list[i];
        if ("focus" in client) {
          return client.focus().then(function (focused) {
            if (focused && "navigate" in focused) return focused.navigate(target).catch(function () {});
            return undefined;
          });
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
      return undefined;
    })
  );
});
