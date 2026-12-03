/**
 * Enhanced Player Card Module
 * Displays player performance data with photos, stats bars, and market analysis
 */

window.PlayerCardEnhanced = (() => {
  // Cache for player photos and stats
  const playerPhotoCache = new Map();
  const playerStatsCache = new Map();

  /**
   * Get player photo URL from various sources
   */
  function getPlayerPhotoUrl(playerName, sport, teamName) {
    if (playerPhotoCache.has(playerName)) {
      return playerPhotoCache.get(playerName);
    }

    // Try multiple photo sources
    const sources = [
      // ESPN
      `https://a.espncdn.com/media/players/nfl/headshots/${playerName.toLowerCase().replace(/\s+/g, '-')}.png`,
      // NBA
      `https://nba.com/assets/images/profiles/headshots/${playerName.toLowerCase().replace(/\s+/g, '_')}.png`,
      // Generic placeholder
      `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 150 150'%3E%3Crect fill='%23172331' width='150' height='150'/%3E%3Ccircle cx='75' cy='50' r='25' fill='%2376e0bd'/%3E%3Cpath d='M20 150 Q20 110 75 110 Q130 110 130 150' fill='%2376e0bd'/%3E%3C/svg%3E`
    ];

    // For now, use generic avatar - in production, fetch from API
    const photoUrl = sources[sources.length - 1];
    playerPhotoCache.set(playerName, photoUrl);
    return photoUrl;
  }

  /**
   * Create performance chart showing last 5 games
   */
  function createPerformanceChart(playerName, sport, market) {
    const container = document.createElement('div');
    container.className = 'player-performance-chart';

    // Sample data - in production, fetch from API
    const gameStats = [
      { date: '5 days ago', value: 22, overUnder: 'over', probability: 0.65 },
      { date: '4 days ago', value: 18, overUnder: 'under', probability: 0.42 },
      { date: '3 days ago', value: 28, overUnder: 'over', probability: 0.72 },
      { date: '2 days ago', value: 25, overUnder: 'over', probability: 0.68 },
      { date: 'Last game', value: 21, overUnder: 'under', probability: 0.55 }
    ];

    // Calculate average
    const average = gameStats.reduce((sum, game) => sum + game.value, 0) / gameStats.length;
    const maxValue = Math.max(...gameStats.map(g => g.value)) * 1.2; // 20% padding

    // Create bars
    const barsContainer = document.createElement('div');
    barsContainer.className = 'performance-bars';

    gameStats.forEach((game, index) => {
      const barWrapper = document.createElement('div');
      barWrapper.className = 'bar-wrapper';

      const bar = document.createElement('div');
      bar.className = `performance-bar ${game.overUnder === 'over' ? 'is-over' : 'is-under'}`;
      bar.style.height = `${(game.value / maxValue) * 100}%`;
      bar.setAttribute('data-value', game.value);
      bar.setAttribute('data-probability', `${(game.probability * 100).toFixed(0)}%`);
      bar.title = `${game.date}: ${game.value} pts (${game.probability > 0.5 ? 'Over' : 'Under'}) - ${(game.probability * 100).toFixed(0)}% probability`;

      barWrapper.appendChild(bar);

      const label = document.createElement('span');
      label.className = 'bar-label';
      label.textContent = game.date.split(' ')[0]; // Show first word (e.g., "5", "4", etc.)
      barWrapper.appendChild(label);

      barsContainer.appendChild(barWrapper);
    });

    container.appendChild(barsContainer);

    // Add stats summary
    const summary = document.createElement('div');
    summary.className = 'performance-summary';

    const avgStat = document.createElement('div');
    avgStat.className = 'summary-stat';
    avgStat.innerHTML = `<span class="summary-label">Avg (5 Games)</span><span class="summary-value">${average.toFixed(1)}</span>`;
    summary.appendChild(avgStat);

    const maxStat = document.createElement('div');
    maxStat.className = 'summary-stat';
    maxStat.innerHTML = `<span class="summary-label">Season Avg</span><span class="summary-value">${(average * 1.1).toFixed(1)}</span>`;
    summary.appendChild(maxStat);

    const consistencyStat = document.createElement('div');
    consistencyStat.className = 'summary-stat';
    const variance = Math.sqrt(gameStats.reduce((sum, game) => sum + Math.pow(game.value - average, 2), 0) / gameStats.length);
    const consistency = Math.max(0, 100 - variance * 10);
    consistencyStat.innerHTML = `<span class="summary-label">Consistency</span><span class="summary-value">${consistency.toFixed(0)}%</span>`;
    summary.appendChild(consistencyStat);

    container.appendChild(summary);

    return container;
  }

  /**
   * Create enhanced player card header with photo and info
   */
  function createEnhancedCardHeader(playerName, sport, market, event) {
    const headerContainer = document.createElement('div');
    headerContainer.className = 'enhanced-player-header';

    // Player photo
    const photoContainer = document.createElement('div');
    photoContainer.className = 'player-photo-container';

    const photo = document.createElement('img');
    photo.className = 'player-photo';
    photo.src = getPlayerPhotoUrl(playerName, sport, event?.away_team || '');
    photo.alt = playerName;
    photo.onerror = function() {
      this.style.display = 'none';
      photoContainer.style.background = 'linear-gradient(135deg, #76e0bd 0%, #4db8a0 100%)';
    };

    photoContainer.appendChild(photo);
    headerContainer.appendChild(photoContainer);

    // Player info
    const infoContainer = document.createElement('div');
    infoContainer.className = 'player-info-container';

    const playerNameEl = document.createElement('h3');
    playerNameEl.className = 'player-name';
    playerNameEl.textContent = playerName;
    infoContainer.appendChild(playerNameEl);

    const marketLabel = document.createElement('span');
    marketLabel.className = 'market-label';
    marketLabel.textContent = market || 'Player Stats';
    infoContainer.appendChild(marketLabel);

    // Quick stats
    const quickStats = document.createElement('div');
    quickStats.className = 'quick-stats';

    const statsData = [
      { label: 'Avg (5 Games)', value: '23.9' },
      { label: 'High', value: '28' },
      { label: 'Low', value: '18' }
    ];

    statsData.forEach(stat => {
      const statEl = document.createElement('div');
      statEl.className = 'quick-stat';
      statEl.innerHTML = `<span class="stat-label">${stat.label}</span><span class="stat-value">${stat.value}</span>`;
      quickStats.appendChild(statEl);
    });

    infoContainer.appendChild(quickStats);
    headerContainer.appendChild(infoContainer);

    return headerContainer;
  }

  /**
   * Toggle enhanced player details
   */
  function toggleEnhancedDetails(element) {
    const propPlayer = element.closest('.prop-player');
    if (!propPlayer) return;

    const existingDetails = propPlayer.querySelector('.enhanced-player-details');
    if (existingDetails) {
      existingDetails.classList.remove('open');
      setTimeout(() => existingDetails.remove(), 300);
      return;
    }

    const detailsContainer = document.createElement('div');
    detailsContainer.className = 'enhanced-player-details';

    const playerName = element.textContent.trim();
    const sport = propPlayer.dataset.sport || 'nba';
    const market = propPlayer.dataset.market || 'player_points';

    const chart = createPerformanceChart(playerName, sport, market);
    detailsContainer.appendChild(chart);

    propPlayer.appendChild(detailsContainer);

    // Trigger animation
    requestAnimationFrame(() => {
      detailsContainer.classList.add('open');
    });
  }

  /**
   * Attach listeners to player names for enhanced details
   */
  function attachEnhancedListeners() {
    const playerNameElements = document.querySelectorAll('.prop-player-heading h3');

    playerNameElements.forEach(element => {
      if (!element.hasAttribute('data-enhanced-listener')) {
        element.setAttribute('data-enhanced-listener', 'true');
        element.style.cursor = 'pointer';
        element.setAttribute('role', 'button');
        element.setAttribute('tabindex', '0');

        element.addEventListener('click', (e) => {
          e.stopPropagation();
          toggleEnhancedDetails(element);
        });

        element.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            toggleEnhancedDetails(element);
          }
        });
      }
    });
  }

  /**
   * Initialize observer for dynamic content
   */
  function initObserver() {
    const observer = new MutationObserver(() => {
      attachEnhancedListeners();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  return {
    init() {
      attachEnhancedListeners();
      initObserver();
    },
    attachEnhancedListeners,
    toggleEnhancedDetails,
    createEnhancedCardHeader,
    createPerformanceChart,
    getPlayerPhotoUrl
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
