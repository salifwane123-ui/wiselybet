function initParlayScreenshots() {
  const sidebar = document.querySelector('nav[aria-label="Dashboard sections"]');
  if (!sidebar || document.querySelector('#submit-parlay-screenshot-link')) return;

  const link = document.createElement('a');
  link.id = 'submit-parlay-screenshot-link';
  link.href = '#';
  link.className = 'sidebar-link';
  link.setAttribute('aria-label', 'Parlay screenshot review availability');
  link.innerHTML = '<span aria-hidden="true">📸</span><span class="link-name">Submit Parlay</span>';
  link.addEventListener('click', event => {
    event.preventDefault();
    window.alert('Screenshot review is currently unavailable. No screenshots can be submitted or reviewed. Previously saved screenshots remain on this device.');
  });

  const followedLink = sidebar.querySelector('[href="#followed"]');
  if (followedLink && followedLink.nextSibling) sidebar.insertBefore(link, followedLink.nextSibling);
  else sidebar.appendChild(link);
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initParlayScreenshots);
} else {
  initParlayScreenshots();
}
