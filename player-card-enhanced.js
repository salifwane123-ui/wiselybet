/**
 * Enhanced Player Card Module - Full-screen player analytics dashboard
 * Displays detailed player stats, performance charts, and historical data
 * Triggered by clicking on player name in player props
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
   * Create performance bar chart (10+ games)
   */
  function createPerformanceChart() {
    const container = document.createElement('div');
    container.className = 'player-analytics-performance';

    const title = document.createElement('h3');
    title.textContent = 'Performance';
    container.appendChild(title);

    // Sample data for 15 games
    const games = Array.from({length: 15}, (_, i) => ({
      date: new Date(Date.now() - (14 - i) * 24 * 60 * 60 * 1000).toLocaleDateString('en-US', {month: 'short', day: '2-digit'}),
      value: Math.floor(Math.random() * 100),
      isOver: Math.random() > 0.5,
      opponent: ['LAL', 'BOS', 'GSW', 'MIA', 'CHI'][Math.floor(Math.random() * 5)]
    }));

    const chartContainer = document.createElement('div');
    chartContainer.className = 'performance-chart-container';

    const barsContainer = document.createElement('div');
    barsContainer.className = 'performance-bars';

    games.forEach((game, idx) => {
      const barWrapper = document.createElement('div');
      barWrapper.className = 'performance-bar-item';

      const bar = document.createElement('div');
      bar.className = `performance-bar ${game.isOver ? 'over' : 'under'}`;
      bar.style.height = `${Math.max(game.value / 100 * 60, 10)}px`;
      bar.title = `${game.opponent} - ${game.value} pts`;

      const icon = document.createElement('div');
      icon.className = `bar-opponent-icon`;
      icon.innerHTML = '🏀';

      barWrapper.appendChild(bar);
      barWrapper.appendChild(icon);

      const dateLabel = document.createElement('div');
      dateLabel.className = 'bar-date-label';
      dateLabel.textContent = game.date;

      barWrapper.appendChild(dateLabel);
      barsContainer.appendChild(barWrapper);
    });

    chartContainer.appendChild(barsContainer);
    container.appendChild(chartContainer);

    return container;
  }

  /**
   * Create price chart (simple line chart)
   */
  function createPriceChart() {
    const container = document.createElement('div');
    container.className = 'player-analytics-price-chart';

    const title = document.createElement('h3');
    title.textContent = 'Price chart';
    container.appendChild(title);

    const chartContainer = document.createElement('div');
    chartContainer.className = 'price-chart-container';

    // Simple SVG line chart
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 400 150');
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.style.width = '100%';
    svg.style.height = '120px';

    // Generate random price points
    const points = Array.from({length: 20}, (_, i) => ({
      x: (i / 19) * 400,
      y: 150 - Math.random() * 100 - 20
    }));

    // Create path
    const pathData = points.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x} ${p.y}`).join(' ');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', pathData);
    path.setAttribute('stroke', '#76e0bd');
    path.setAttribute('stroke-width', '2');
    path.setAttribute('fill', 'none');

    svg.appendChild(path);
    chartContainer.appendChild(svg);
    container.appendChild(chartContainer);

    return container;
  }

  /**
   * Create statistics panel
   */
  function createStatisticsPanel() {
    const container = document.createElement('div');
    container.className = 'player-analytics-stats';

    const title = document.createElement('h3');
    title.textContent = 'Statistics';
    container.appendChild(title);

    const stats = [
      { label: 'Match played', value: '42', icon: '🎮' },
      { label: 'Minutes played', value: '2562', icon: '⏱️' },
      { label: 'Goals', value: '17', icon: '⚽' },
      { label: 'Was replaced', value: '14', icon: '🔄' },
      { label: 'Starting lineup', value: '38', icon: '⭐' },
      { label: 'Yellow cards', value: '2', icon: '🟨' }
    ];

    const statsList = document.createElement('div');
    statsList.className = 'stats-list';

    stats.forEach(stat => {
      const statItem = document.createElement('div');
      statItem.className = 'stat-row';

      const label = document.createElement('div');
      label.className = 'stat-label';
      label.textContent = stat.label;

      const value = document.createElement('div');
      value.className = 'stat-value';
      value.textContent = stat.value;

      statItem.appendChild(label);
      statItem.appendChild(value);
      statsList.appendChild(statItem);
    });

    container.appendChild(statsList);
    return container;
  }

  /**
   * Create the full analytics modal/panel
   */
  function createAnalyticsPanel(playerName, sport, event) {
    const panel = document.createElement('div');
    panel.className = 'player-analytics-modal';

    const header = document.createElement('div');
    header.className = 'analytics-header';

    const backButton = document.createElement('button');
    backButton.className = 'back-button';
    backButton.textContent = '← Back to my team';
    backButton.addEventListener('click', () => {
      panel.remove();
      const overlay = document.querySelector('.analytics-overlay');
      if (overlay) overlay.remove();
    });

    const teamNav = document.createElement('div');
    teamNav.className = 'team-navigation';
    teamNav.innerHTML = `
      <span>Home</span>
      <span>My team</span>
      <span>Tournaments</span>
      <span>Leaderboard</span>
      <span>How to play</span>
    `;

    header.appendChild(backButton);
    header.appendChild(teamNav);
    panel.appendChild(header);

    // Main content
    const content = document.createElement('div');
    content.className = 'analytics-content';

    // Left sidebar with player info
    const leftPanel = document.createElement('div');
    leftPanel.className = 'analytics-left-panel';

    const photoContainer = document.createElement('div');
    photoContainer.className = 'player-photo-container';

    const photo = document.createElement('img');
    photo.src = getPlayerPhotoUrl(playerName);
    photo.alt = playerName;
    photo.className = 'player-photo-large';

    photoContainer.appendChild(photo);
    leftPanel.appendChild(photoContainer);

    const playerInfo = document.createElement('div');
    playerInfo.className = 'player-info-panel';
    playerInfo.innerHTML = `
      <h2>${playerName}</h2>
      <div class="player-stats-grid">
        <div class="info-row">
          <span class="info-label">Position</span>
          <span class="info-value">Forward</span>
        </div>
        <div class="info-row">
          <span class="info-label">Match played</span>
          <span class="info-value">42</span>
        </div>
        <div class="info-row">
          <span class="info-label">Goals</span>
          <span class="info-value">17</span>
        </div>
      </div>
      <div class="player-actions">
        <button class="btn-primary">Add to my team</button>
        <button class="btn-secondary">$105</button>
      </div>
    `;

    leftPanel.appendChild(playerInfo);
    content.appendChild(leftPanel);

    // Right panel with charts
    const rightPanel = document.createElement('div');
    rightPanel.className = 'analytics-right-panel';

    rightPanel.appendChild(createPerformanceChart());
    rightPanel.appendChild(createPriceChart());

    content.appendChild(rightPanel);

    // Bottom stats panel
    const bottomPanel = document.createElement('div');
    bottomPanel.className = 'analytics-bottom-panel';
    bottomPanel.appendChild(createStatisticsPanel());

    panel.appendChild(content);
    panel.appendChild(bottomPanel);

    return panel;
  }

  /**
   * Attach click listeners to player names
   */
  function attachPlayerClickListeners() {
    const playerHeadings = document.querySelectorAll('.prop-player-heading h3');
    
    playerHeadings.forEach(heading => {
      if (heading.dataset.enhancedListenerAttached) return;
      
      heading.style.cursor = 'pointer';
      heading.dataset.enhancedListenerAttached = 'true';

      heading.addEventListener('click', (e) => {
        e.stopPropagation();
        const playerName = heading.textContent.trim();
        const card = heading.closest('article.prop-player');
        
        if (card) {
          // Extract sport and event from card or page context
          const sport = document.body.dataset.sport || 'basketball';
          const event = 'current';
          
          const panel = createAnalyticsPanel(playerName, sport, event);
          document.body.appendChild(panel);
          
          // Add overlay
          const overlay = document.createElement('div');
          overlay.className = 'analytics-overlay';
          overlay.addEventListener('click', () => {
            panel.remove();
            overlay.remove();
          });
          document.body.appendChild(overlay);
        }
      });
    });
  }

  /**
   * Scan for new player cards
   */
  function scanAndAttach() {
    attachPlayerClickListeners();
  }

  /**
   * Initialize observer for dynamic cards
   */
  function initObserver() {
    const observer = new MutationObserver(() => {
      scanAndAttach();
    });

    const container = document.getElementById('prop-results-element');
    if (container) {
      observer.observe(container, {
        childList: true,
        subtree: true
      });
    }
  }

  return {
    init() {
      setTimeout(() => {
        scanAndAttach();
        initObserver();
      }, 100);
    },
    attach: attachPlayerClickListeners,
    scan: scanAndAttach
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
