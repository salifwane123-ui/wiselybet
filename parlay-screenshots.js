/**
 * Parlay screenshot submission feature
 * Allows users to submit parlay screenshots for expert review
 */

const SCREENSHOTS_STORAGE_KEY = 'parlay_screenshots_v1';

class ParlayScreenshotUI {
  constructor() {
    this.submissions = this.loadSubmissions();
  }

  loadSubmissions() {
    try {
      const stored = localStorage.getItem(SCREENSHOTS_STORAGE_KEY);
      return stored ? JSON.parse(stored) : [];
    } catch (err) {
      console.warn('Failed to load submissions:', err);
      return [];
    }
  }

  saveSubmissions() {
    try {
      localStorage.setItem(SCREENSHOTS_STORAGE_KEY, JSON.stringify(this.submissions));
    } catch (err) {
      console.warn('Failed to save submissions:', err);
    }
  }

  generateId() {
    return `parlay_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
  }

  addSubmission(imageData, parlayData) {
    const submission = {
      id: this.generateId(),
      timestamp: Date.now(),
      imageData,
      parlayData,
      status: 'pending'
    };
    this.submissions.push(submission);
    this.saveSubmissions();
    return submission.id;
  }

  initialize() {
    try {
      this.createButton();
      this.createModal();
      this.attachEventListeners();
    } catch (err) {
      console.error('Failed to initialize parlay screenshot feature:', err);
    }
  }

  createButton() {
    const sidebarNav = document.querySelector('nav[aria-label="Dashboard sections"]');
    if (!sidebarNav) {
      console.warn('Sidebar navigation not found');
      return;
    }

    const link = document.createElement('a');
    link.id = 'submit-parlay-screenshot-link';
    link.href = '#';
    link.className = 'sidebar-link';
    link.setAttribute('aria-label', 'Submit parlay screenshot for expert review');
    link.innerHTML = '<span aria-hidden="true">📸</span><span class="link-name">Submit Parlay</span>';

    link.addEventListener('click', (e) => {
      e.preventDefault();
      this.showModal();
    });

    // Insert after Followed link
    const followedLink = sidebarNav.querySelector('[href="#followed"]');
    if (followedLink && followedLink.nextSibling) {
      sidebarNav.insertBefore(link, followedLink.nextSibling);
    } else {
      sidebarNav.appendChild(link);
    }
  }

  createModal() {
    const modal = document.createElement('div');
    modal.id = 'parlay-screenshot-modal';
    modal.className = 'parlay-screenshot-modal';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'screenshot-modal-title');

    modal.innerHTML = `
      <div class="parlay-screenshot-overlay"></div>
      <div class="parlay-screenshot-content">
        <div class="parlay-screenshot-header">
          <h2 id="screenshot-modal-title">Submit Parlay Screenshot</h2>
          <button class="parlay-screenshot-close" aria-label="Close modal">✕</button>
        </div>
        
        <div class="parlay-screenshot-body">
          <div class="parlay-screenshot-upload">
            <input type="file" id="parlay-file-input" accept="image/*" hidden>
            <div class="parlay-upload-zone">
              <div class="parlay-upload-icon">📸</div>
              <p>Drop your parlay screenshot here or click to select</p>
              <small>Supports PNG, JPG, and other common image formats</small>
            </div>
          </div>
          
          <div class="parlay-screenshot-form" hidden>
            <div class="parlay-form-group">
              <label for="parlay-sportsbook">Sportsbook</label>
              <input type="text" id="parlay-sportsbook" placeholder="e.g., DraftKings, FanDuel" />
            </div>
            
            <div class="parlay-form-group">
              <label for="parlay-bet-amount">Bet Amount ($)</label>
              <input type="number" id="parlay-bet-amount" placeholder="10.00" step="0.01" min="0" />
            </div>
            
            <div class="parlay-form-group">
              <label for="parlay-notes">Notes (optional)</label>
              <textarea id="parlay-notes" placeholder="Add any notes about this parlay..."></textarea>
            </div>
            
            <button class="parlay-submit-btn" type="button">Submit for Expert Review</button>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(modal);
    this.modal = modal;
  }

  attachEventListeners() {
    const fileInput = this.modal.querySelector('#parlay-file-input');
    const uploadZone = this.modal.querySelector('.parlay-upload-zone');
    const form = this.modal.querySelector('.parlay-screenshot-form');
    const closeBtn = this.modal.querySelector('.parlay-screenshot-close');
    const overlay = this.modal.querySelector('.parlay-screenshot-overlay');
    const submitBtn = this.modal.querySelector('.parlay-submit-btn');

    // File upload
    uploadZone.addEventListener('click', () => fileInput.click());
    
    uploadZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      uploadZone.classList.add('dragover');
    });
    
    uploadZone.addEventListener('dragleave', () => {
      uploadZone.classList.remove('dragover');
    });
    
    uploadZone.addEventListener('drop', (e) => {
      e.preventDefault();
      uploadZone.classList.remove('dragover');
      if (e.dataTransfer.files[0]) {
        fileInput.files = e.dataTransfer.files;
        this.handleFileSelect(e.dataTransfer.files[0]);
      }
    });

    fileInput.addEventListener('change', (e) => {
      if (e.target.files[0]) {
        this.handleFileSelect(e.target.files[0]);
      }
    });

    // Modal controls
    closeBtn.addEventListener('click', () => this.hideModal());
    overlay.addEventListener('click', () => this.hideModal());

    // Submit
    submitBtn.addEventListener('click', () => this.submitParlay());
  }

  handleFileSelect(file) {
    if (!file.type.startsWith('image/')) {
      alert('Please select an image file');
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const uploadZone = this.modal.querySelector('.parlay-upload-zone');
      const form = this.modal.querySelector('.parlay-screenshot-form');
      
      uploadZone.style.display = 'none';
      form.hidden = false;
      
      this.currentImageData = e.target.result;
    };
    reader.readAsDataURL(file);
  }

  submitParlay() {
    if (!this.currentImageData) {
      alert('Please select an image');
      return;
    }

    const sportsbook = this.modal.querySelector('#parlay-sportsbook').value;
    const betAmount = parseFloat(this.modal.querySelector('#parlay-bet-amount').value) || 0;
    const notes = this.modal.querySelector('#parlay-notes').value;

    if (!sportsbook || !betAmount) {
      alert('Please fill in Sportsbook and Bet Amount');
      return;
    }

    const parlayData = {
      sportsbook,
      betAmount,
      notes,
      createdAt: new Date().toISOString()
    };

    try {
      this.addSubmission(this.currentImageData, parlayData);
      alert('✓ Parlay submitted! Expert review pending.');
      this.resetForm();
      this.hideModal();
    } catch (err) {
      alert('Error submitting parlay: ' + err.message);
      console.error('Submission error:', err);
    }
  }

  resetForm() {
    this.modal.querySelector('#parlay-file-input').value = '';
    this.modal.querySelector('#parlay-sportsbook').value = '';
    this.modal.querySelector('#parlay-bet-amount').value = '';
    this.modal.querySelector('#parlay-notes').value = '';
    this.modal.querySelector('.parlay-upload-zone').style.display = '';
    this.modal.querySelector('.parlay-screenshot-form').hidden = true;
    this.currentImageData = null;
  }

  showModal() {
    this.modal.style.display = 'flex';
  }

  hideModal() {
    this.modal.style.display = 'none';
    this.resetForm();
  }
}

// Initialize when sidebar is available
try {
  const sidebarNav = document.querySelector('nav[aria-label="Dashboard sections"]');
  if (sidebarNav) {
    const ui = new ParlayScreenshotUI();
    ui.initialize();
    window.parlayScreenshotUI = ui;
  }
} catch (err) {
  console.error('Failed to initialize parlay screenshot feature:', err);
}
