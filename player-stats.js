// Player Stats Expansion Module
// Displays player statistics in an expandable panel when clicking on player names

window.PlayerStats = (() => {
  const STATS_TEMPLATE = {
    PPG: { label: 'Points/Game', unit: '' },
    Assists: { label: 'Assists', unit: '/game' },
    Rebounds: { label: 'Rebounds', unit: '/game' },
    'FG%': { label: 'Field Goal %', unit: '' },
    '3P%': { label: 'Three Point %', unit: '' },
    'FT%': { label: 'Free Throw %', unit: '' }
  };

  function createStatsPanel(playerName, stats) {
    const panel = document.createElement('div');
    panel.className = 'player-stats-panel';
    panel.setAttribute('aria-label', `${playerName} statistics panel`);

    const header = document.createElement('div');
    header.className = 'player-stats-header';

    const title = document.createElement('h3');
    title.className = 'player-stats-title';
    title.textContent = `${playerName} Stats`;
    header.appendChild(title);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'player-stats-close';
    closeBtn.innerHTML = '&times;';
    closeBtn.setAttribute('aria-label', 'Close stats panel');
    closeBtn.addEventListener('click', () => removeStatsPanel(panel));
    header.appendChild(closeBtn);

    panel.appendChild(header);

    const content = document.createElement('div');
    content.className = 'player-stats-content';

    Object.entries(stats).forEach(([key, value]) => {
      const stat = STATS_TEMPLATE[key] || { label: key, unit: '' };
      const statItem = document.createElement('div');
      statItem.className = 'stat-item';

      const label = document.createElement('span');
      label.className = 'stat-label';
      label.textContent = stat.label;
      statItem.appendChild(label);

      const barContainer = document.createElement('div');
      barContainer.className = 'stat-bar-container';

      const bar = document.createElement('div');
      bar.className = 'stat-bar';
      
      // Convert value to percentage (0-100)
      let percentage = typeof value === 'number' ? Math.min(value, 100) : 0;
      bar.style.width = `${percentage}%`;
      
      barContainer.appendChild(bar);

      const valueSpan = document.createElement('span');
      valueSpan.className = 'stat-value';
      valueSpan.textContent = `${value}${stat.unit ? ' ' + stat.unit : ''}`;
      
      statItem.appendChild(barContainer);
      statItem.appendChild(valueSpan);
      content.appendChild(statItem);
    });

    panel.appendChild(content);
    return panel;
  }

  function getPlayerStats(playerName) {
    // Sample stats data - in production, this would fetch from an API
    const statsMap = {
      'default': {
        'PPG': 25.4,
        'Assists': 5.2,
        'Rebounds': 7.1,
        'FG%': 48.5,
        '3P%': 38.2,
        'FT%': 82.1
      }
    };
    return statsMap[playerName] || statsMap['default'];
  }

  function togglePlayerStats(playerNameElement) {
    // Check if stats panel already exists for this player
    const propPlayer = playerNameElement.closest('.prop-player');
    const existing = propPlayer?.querySelector('.player-stats-panel');
    
    if (existing) {
      removeStatsPanel(existing);
      return;
    }

    const playerName = playerNameElement.textContent.trim();
    const stats = getPlayerStats(playerName);
    
    const panel = createStatsPanel(playerName, stats);
    
    // Find the prop-player container
    const propPlayerContainer = playerNameElement.closest('.prop-player');
    if (propPlayerContainer) {
      // Insert the panel after the heading
      playerNameElement.closest('.prop-player-heading').after(panel);
      
      // Trigger animation
      requestAnimationFrame(() => {
        panel.classList.add('open');
      });
    }
  }

  function removeStatsPanel(panel) {
    panel.classList.remove('open');
    setTimeout(() => {
      panel.closest('.player-row')?.remove();
    }, 300);
  }

  function attachPlayerNameListeners() {
    // Find all player names in player props and make them clickable
    // Look for h3 tags inside .prop-player-heading divs
    const playerNameElements = document.querySelectorAll('.prop-player-heading h3');
    
    playerNameElements.forEach(element => {
      if (!element.hasAttribute('data-stats-listener')) {
        element.setAttribute('data-stats-listener', 'true');
        element.style.cursor = 'pointer';
        element.setAttribute('role', 'button');
        element.setAttribute('tabindex', '0');
        
        element.addEventListener('click', (e) => {
          e.stopPropagation();
          togglePlayerStats(element);
        });

        element.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            e.stopPropagation();
            togglePlayerStats(element);
          }
        });
      }
    });
  }

  // Watch for DOM changes to handle dynamically added player names
  function initObserver() {
    const observer = new MutationObserver(() => {
      attachPlayerNameListeners();
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  return {
    init() {
      attachPlayerNameListeners();
      initObserver();
    },
    attachPlayerNameListeners,
    togglePlayerStats,
    createStatsPanel,
    getPlayerStats
  };
})();

// Initialize when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    PlayerStats.init();
  });
} else {
  PlayerStats.init();
}
