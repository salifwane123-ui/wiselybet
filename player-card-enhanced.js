/**
 * Enhanced Player Card Module - Adds player photo and 5-game stats to player prop cards
 * Layout: Photo on LEFT with stats below, keeps existing elements on RIGHT
 */

window.PlayerCardEnhanced = (() => {
  const playerPhotoCache = new Map();

  /**
   * Generate avatar data URI with player initials
   */
  function getPlayerPhotoUrl(playerName) {
    if (playerPhotoCache.has(playerName)) {
      return playerPhotoCache.get(playerName);
    }

    const initials = playerName.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
    const colors = ['#76e0bd', '#4db8a0', '#5ba88c', '#40938c', '#2a7f7e'];
    const colorIndex = playerName.charCodeAt(0) % colors.length;
    const bgColor = colors[colorIndex];
    
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">
      <circle cx="50" cy="50" r="50" fill="${bgColor}"/>
      <text x="50" y="60" font-size="40" font-weight="bold" text-anchor="middle" fill="white" font-family="system-ui">${initials}</text>
    </svg>`;
    
    const encoded = svg.replace(/'/g, '%27').replace(/"/g, '%22').replace(/\n/g, '').replace(/#/g, '%23').replace(/</g, '%3C').replace(/>/g, '%3E').replace(/ /g, '%20');
    const dataUri = `data:image/svg+xml,${encoded}`;
    playerPhotoCache.set(playerName, dataUri);
    return dataUri;
  }

  /**
   * Create 5-game performance bars
   */
  function createPerformanceDisplay(playerName) {
    const container = document.createElement('div');
    container.className = 'player-stats-compact';

    // Sample data - in production, fetch real game data
    const games = [
      { label: '5G', value: 22, pct: 68 },
      { label: '4G', value: 18, pct: 42 },
      { label: '3G', value: 28, pct: 72 },
      { label: '2G', value: 25, pct: 68 },
      { label: '1G', value: 21, pct: 55 }
    ];

    const statsRow = document.createElement('div');
    statsRow.className = 'stats-row';

    games.forEach((game, idx) => {
      const stat = document.createElement('div');
      stat.className = 'stat-item';

      const bar = document.createElement('div');
      bar.className = `stat-bar ${game.pct > 50 ? 'is-over' : 'is-under'}`;
      bar.style.height = `${Math.min(game.value / 30 * 100, 100)}%`;
      bar.title = `${game.label}: ${game.value} pts (${game.pct}%)`;

      const label = document.createElement('span');
      label.className = 'stat-label';
      label.textContent = game.label;

      stat.appendChild(bar);
      stat.appendChild(label);
      statsRow.appendChild(stat);
    });

    container.appendChild(statsRow);

    // Average stats
    const avgContainer = document.createElement('div');
    avgContainer.className = 'avg-stats';

    const avg = games.reduce((sum, g) => sum + g.value, 0) / games.length;
    avgContainer.innerHTML = `
      <span class="avg-label">Avg:</span>
      <span class="avg-value">${avg.toFixed(1)}</span>
    `;

    container.appendChild(avgContainer);

    return container;
  }

  /**
   * Enhance an existing prop-player card by inserting photo + stats before the heading
   * Keeps existing header elements (probability, line count, buttons) intact
   */
  function enhancePlayerCard(cardElement) {
    if (cardElement.classList.contains('enhanced-player-card')) return;
    
    const header = cardElement.querySelector('.prop-player-header');
    const playerHeadingDiv = cardElement.querySelector('.prop-player-heading');
    const playerNameElement = playerHeadingDiv?.querySelector('h3');
    
    if (!header || !playerHeadingDiv || !playerNameElement) return;

    cardElement.classList.add('enhanced-player-card');

    // Check if already has photo
    if (cardElement.querySelector('.player-avatar-container')) return;

    const playerName = playerNameElement.textContent.trim();
    
    // Create a wrapper that contains photo + stats BELOW it
    const wrapper = document.createElement('div');
    wrapper.className = 'player-avatar-container';

    // Add photo
    const photo = document.createElement('img');
    photo.className = 'player-avatar';
    photo.src = getPlayerPhotoUrl(playerName);
    photo.alt = playerName;
    wrapper.appendChild(photo);

    // Add performance stats below the photo
    const statsDisplay = createPerformanceDisplay(playerName);
    wrapper.appendChild(statsDisplay);

    // Insert wrapper at the beginning of the header, before prop-player-heading
    header.insertBefore(wrapper, playerHeadingDiv);
  }

  /**
   * Scan and enhance all player cards
   */
  function scanAndEnhanceCards() {
    const cards = document.querySelectorAll('article.prop-player:not(.enhanced-player-card)');
    for (const card of cards) {
      enhancePlayerCard(card);
    }
  }

  /**
   * Initialize observer for dynamically added cards
   */
  function initObserver() {
    const observer = new MutationObserver(() => {
      scanAndEnhanceCards();
    });

    const container = document.getElementById('prop-results-element');
    if (container) {
      observer.observe(container, {
        childList: true,
        subtree: false
      });
    }
  }

  return {
    init() {
      // Wait a bit for DOM to be fully ready
      setTimeout(() => {
        scanAndEnhanceCards();
        initObserver();
      }, 100);
    },
    enhance: enhancePlayerCard,
    scan: scanAndEnhanceCards
  };
})();

// Initialize when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    PlayerCardEnhanced.init();
  });
} else {
  PlayerCardEnhanced.init();
}
