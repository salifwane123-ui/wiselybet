class ParlayScreenshotManager {
  constructor() {
    this.screenshots = this.loadScreenshots();
    this.pendingReview = this.loadPendingReview();
  }

  loadScreenshots() {
    try {
      const data = localStorage.getItem('parlay_screenshots');
      return data ? JSON.parse(data) : [];
    } catch (e) {
      console.error('Failed to load parlay screenshots:', e);
      return [];
    }
  }

  saveScratch(screenshot) {
    this.pendingReview = screenshot;
    localStorage.setItem('parlay_screenshot_pending', JSON.stringify(screenshot));
  }

  loadPendingReview() {
    try {
      const data = localStorage.getItem('parlay_screenshot_pending');
      return data ? JSON.parse(data) : null;
    } catch (e) {
      console.error('Failed to load pending review:', e);
      return null;
    }
  }

  submitScreenshot(screenshotData) {
    const screenshot = {
      id: Date.now(),
      timestamp: new Date().toISOString(),
      data: screenshotData,
      status: 'pending_review'
    };
    this.screenshots.push(screenshot);
    localStorage.setItem('parlay_screenshots', JSON.stringify(this.screenshots));
    this.pendingReview = null;
    localStorage.removeItem('parlay_screenshot_pending');
    return screenshot;
  }

  getScreenshots() {
    return this.screenshots;
  }

  getPendingReview() {
    return this.pendingReview;
  }
}

class ParlayScreenshotUI {
  constructor(manager) {
    this.manager = manager;
    this.modalOpen = false;
    this.init();
  }

  init() {
    // Initialize button after a short delay to ensure DOM is ready
    setTimeout(() => this.createButton(), 500);
  }

  createButton() {
    // Find the sidebar-links nav container
    const navContainer = document.querySelector('nav.sidebar-links');
    if (!navContainer) {
      console.warn('Sidebar navigation container not found, retrying...');
      setTimeout(() => this.createButton(), 500);
      return;
    }

    // Check if button already exists
    if (document.getElementById('submit-parlay-screenshot-btn')) {
      return;
    }

    const button = document.createElement('button');
    button.id = 'submit-parlay-screenshot-btn';
    button.className = 'sidebar-link';
    button.innerHTML = '<span aria-hidden="true">📸</span><span class="link-name">Submit Parlay</span>';
    button.setAttribute('title', 'Submit a parlay screenshot for expert review');

    button.addEventListener('click', (e) => {
      e.preventDefault();
      this.showModal();
    });

    // Insert as the last nav button
    navContainer.appendChild(button);
  }

  showModal() {
    if (this.modalOpen) return;
    this.modalOpen = true;

    const modal = document.createElement('div');
    modal.id = 'parlay-screenshot-modal';
    modal.className = 'screenshot-modal';

    const content = document.createElement('div');
    content.className = 'screenshot-modal-content';

    const header = document.createElement('div');
    header.className = 'screenshot-modal-header';

    const title = document.createElement('h2');
    title.textContent = 'Submit Parlay Screenshot';
    header.appendChild(title);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'screenshot-modal-close';
    closeBtn.innerHTML = '✕';
    closeBtn.onclick = () => this.closeModal();
    header.appendChild(closeBtn);

    content.appendChild(header);

    // Tabs for screenshot vs manual entry
    const tabContainer = document.createElement('div');
    tabContainer.className = 'screenshot-tab-container';

    const uploadTab = document.createElement('button');
    uploadTab.className = 'screenshot-tab-btn active';
    uploadTab.textContent = 'Upload Screenshot';
    uploadTab.onclick = () => this.switchTab('upload');

    const manualTab = document.createElement('button');
    manualTab.className = 'screenshot-tab-btn';
    manualTab.textContent = 'Manual Entry';
    manualTab.onclick = () => this.switchTab('manual');

    tabContainer.appendChild(uploadTab);
    tabContainer.appendChild(manualTab);
    content.appendChild(tabContainer);

    // Upload form
    const uploadForm = document.createElement('div');
    uploadForm.id = 'upload-tab-content';
    uploadForm.className = 'screenshot-form-content active';

    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = 'image/*';
    fileInput.id = 'parlay-file-input';
    fileInput.onchange = (e) => this.handleFileUpload(e);

    const fileLabel = document.createElement('label');
    fileLabel.htmlFor = 'parlay-file-input';
    fileLabel.className = 'file-upload-label';
    fileLabel.innerHTML = '📁 Choose Image or Drag & Drop';

    uploadForm.appendChild(fileLabel);
    uploadForm.appendChild(fileInput);
    content.appendChild(uploadForm);

    // Manual entry form
    const manualForm = document.createElement('div');
    manualForm.id = 'manual-tab-content';
    manualForm.className = 'screenshot-form-content';

    const teamLabel = document.createElement('label');
    teamLabel.textContent = 'Teams/Players:';
    const teamInput = document.createElement('input');
    teamInput.type = 'text';
    teamInput.id = 'manual-teams';
    teamInput.placeholder = 'e.g., Celtics ML, Jrue Holiday 4+ Assists';
    teamInput.className = 'screenshot-form-input';

    const oddsLabel = document.createElement('label');
    oddsLabel.textContent = 'Odds:';
    const oddsInput = document.createElement('input');
    oddsInput.type = 'text';
    oddsInput.id = 'manual-odds';
    oddsInput.placeholder = 'e.g., -110';
    oddsInput.className = 'screenshot-form-input';

    const notesLabel = document.createElement('label');
    notesLabel.textContent = 'Notes:';
    const notesInput = document.createElement('textarea');
    notesInput.id = 'manual-notes';
    notesInput.placeholder = 'Add any additional notes about this parlay...';
    notesInput.className = 'screenshot-form-input';
    notesInput.rows = 4;

    manualForm.appendChild(teamLabel);
    manualForm.appendChild(teamInput);
    manualForm.appendChild(oddsLabel);
    manualForm.appendChild(oddsInput);
    manualForm.appendChild(notesLabel);
    manualForm.appendChild(notesInput);
    content.appendChild(manualForm);

    // Submit button
    const submitBtn = document.createElement('button');
    submitBtn.className = 'screenshot-submit-btn';
    submitBtn.textContent = 'Submit for Review';
    submitBtn.onclick = () => this.submitForm();

    const footer = document.createElement('div');
    footer.className = 'screenshot-modal-footer';
    footer.appendChild(submitBtn);
    content.appendChild(footer);

    modal.appendChild(content);
    document.body.appendChild(modal);

    // Add drag & drop support
    this.addDragDropSupport(uploadForm, fileInput);
  }

  switchTab(tab) {
    const uploadContent = document.getElementById('upload-tab-content');
    const manualContent = document.getElementById('manual-tab-content');
    const tabBtns = document.querySelectorAll('.screenshot-tab-btn');

    tabBtns.forEach(btn => btn.classList.remove('active'));
    if (tab === 'upload') {
      uploadContent.classList.add('active');
      manualContent.classList.remove('active');
      tabBtns[0].classList.add('active');
    } else {
      manualContent.classList.add('active');
      uploadContent.classList.remove('active');
      tabBtns[1].classList.add('active');
    }
  }

  addDragDropSupport(container, fileInput) {
    ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(eventName => {
      container.addEventListener(eventName, preventDefaults, false);
    });

    function preventDefaults(e) {
      e.preventDefault();
      e.stopPropagation();
    }

    ['dragenter', 'dragover'].forEach(eventName => {
      container.addEventListener(eventName, () => {
        container.style.borderColor = '#00ff00';
      }, false);
    });

    ['dragleave', 'drop'].forEach(eventName => {
      container.addEventListener(eventName, () => {
        container.style.borderColor = '#666';
      }, false);
    });

    container.addEventListener('drop', (e) => {
      const dt = e.dataTransfer;
      const files = dt.files;
      fileInput.files = files;
      this.handleFileUpload({ target: { files } });
    }, false);
  }

  handleFileUpload(e) {
    const file = e.target.files[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (event) => {
      this.manager.saveScratch({
        type: 'screenshot',
        file: file.name,
        data: event.target.result,
        timestamp: new Date().toISOString()
      });
    };
    reader.readAsDataURL(file);
  }

  submitForm() {
    const uploadContent = document.getElementById('upload-tab-content');
    if (uploadContent.classList.contains('active')) {
      // Screenshot submission
      if (!this.manager.getPendingReview()) {
        alert('Please select an image first');
        return;
      }
      this.manager.submitScreenshot(this.manager.getPendingReview());
    } else {
      // Manual entry submission
      const teams = document.getElementById('manual-teams').value;
      const odds = document.getElementById('manual-odds').value;
      const notes = document.getElementById('manual-notes').value;

      if (!teams || !odds) {
        alert('Please fill in teams and odds');
        return;
      }

      this.manager.submitScreenshot({
        type: 'manual',
        teams,
        odds,
        notes,
        timestamp: new Date().toISOString()
      });
    }

    alert('Parlay submitted for expert review!');
    this.closeModal();
  }

  closeModal() {
    const modal = document.getElementById('parlay-screenshot-modal');
    if (modal) {
      modal.remove();
    }
    this.modalOpen = false;
  }
}

// Initialize when DOM is ready
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    const manager = new ParlayScreenshotManager();
    new ParlayScreenshotUI(manager);
  });
} else {
  const manager = new ParlayScreenshotManager();
  new ParlayScreenshotUI(manager);
}
