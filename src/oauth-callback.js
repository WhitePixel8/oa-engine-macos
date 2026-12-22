const result = document.body.dataset.spotifyResult;
if (window.opener && !window.opener.closed) {
  window.opener.postMessage({ type: "the-roll:spotify-auth", result }, window.location.origin);
  window.close();
}
