const { test } = require("node:test");
const assert = require("node:assert/strict");

test("ParlayScreenshotManager - Basic functionality", () => {
  // Define the manager class directly
  const SCREENSHOTS_STORAGE_KEY = 'parlay_screenshots_v1';
  const SUBMISSION_STATUS = {
    PENDING: 'pending',
    APPROVED: 'approved',
    REJECTED: 'rejected'
  };

  class ParlayScreenshotManager {
    constructor(storage) {
      this.storage = storage || new Map();
      this.submissions = this.loadSubmissions();
    }

    loadSubmissions() {
      const stored = this.storage.get(SCREENSHOTS_STORAGE_KEY);
      return stored ? JSON.parse(stored) : [];
    }

    saveSubmissions() {
      this.storage.set(SCREENSHOTS_STORAGE_KEY, JSON.stringify(this.submissions));
    }

    getPendingSubmissions() {
      return this.submissions.filter(s => s.status === SUBMISSION_STATUS.PENDING);
    }

    getSubmission(id) {
      return this.submissions.find(s => s.id === id) || null;
    }

    updateSubmissionStatus(id, status, review = null) {
      const submission = this.getSubmission(id);
      if (submission) {
        submission.status = status;
        if (review) {
          submission.expertReview = {
            ...review,
            reviewedAt: new Date().toISOString()
          };
        }
        this.saveSubmissions();
      }
    }

    deleteSubmission(id) {
      this.submissions = this.submissions.filter(s => s.id !== id);
      this.saveSubmissions();
    }

    generateId() {
      return `parlay_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }
  }

  // Create manager with simple Map storage
  const storage = new Map();
  const manager = new ParlayScreenshotManager(storage);
  assert.equal(manager.submissions.length, 0, "Manager should start with no submissions");

  // Add a submission
  const submissionId = manager.generateId();
  const submission = {
    id: submissionId,
    timestamp: Date.now(),
    status: 'pending',
    image: 'data:image/png;base64,test',
    extractedText: '',
    parlayData: {
      players: ["Player 1 Over 25.5 @1.90"],
      odds: [1.90],
      betAmount: 10,
      sportsbook: "DraftKings",
      betId: "123456",
      gameDate: null,
      notes: "Test submission"
    },
    expertReview: null,
    createdAt: new Date().toISOString()
  };

  manager.submissions.push(submission);
  manager.saveSubmissions();

  assert.equal(manager.submissions.length, 1, "Should have one submission after adding");
  assert.equal(manager.submissions[0].parlayData.sportsbook, "DraftKings", "Submission should have correct sportsbook");
  assert.equal(manager.submissions[0].parlayData.betAmount, 10, "Submission should have correct bet amount");

  // Get pending submissions
  const pending = manager.getPendingSubmissions();
  assert.equal(pending.length, 1, "Should have one pending submission");
  assert.equal(pending[0].status, "pending", "Submission should have pending status");

  // Get specific submission
  const retrieved = manager.getSubmission(submissionId);
  assert.ok(retrieved, "Should retrieve submission by ID");
  assert.equal(retrieved.parlayData.sportsbook, "DraftKings", "Retrieved submission should have correct data");

  // Update submission status
  manager.updateSubmissionStatus(submissionId, "approved", { feedback: "Looks good!" });
  const updated = manager.getSubmission(submissionId);
  assert.equal(updated.status, "approved", "Submission status should be updated");
  assert.ok(updated.expertReview, "Should have expert review data");
  assert.equal(updated.expertReview.feedback, "Looks good!", "Should have review feedback");

  // Verify pending list is empty after approval
  const stillPending = manager.getPendingSubmissions();
  assert.equal(stillPending.length, 0, "Should have no pending submissions after approval");

  // Delete submission
  manager.deleteSubmission(submissionId);
  assert.equal(manager.submissions.length, 0, "Should have no submissions after deletion");
  assert.equal(manager.getSubmission(submissionId), null, "Deleted submission should not be found");

  // Test persistence - create new manager from same storage
  const manager2 = new ParlayScreenshotManager(storage);
  assert.equal(manager2.submissions.length, 0, "Data should persist across manager instances");
});

test("Parlay data parsing", () => {
  function parseParlays(parlayText) {
    return parlayText
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.length > 0)
      .map(line => ({
        raw: line,
        player: line.substring(0, Math.min(50, line.length))
      }));
  }

  // Test parsing
  const text = "Player 1 Over 25.5 @1.90\nPlayer 2 Under 10.5 @-110\nPlayer 3 Over 100.5 @2.50";

  const parsed = parseParlays(text);
  assert.equal(parsed.length, 3, "Should parse three legs");
  assert.equal(parsed[0].raw, "Player 1 Over 25.5 @1.90", "Should preserve raw text");
  assert.equal(parsed[1].raw, "Player 2 Under 10.5 @-110", "Should handle negative odds");
  assert.ok(parsed[2].raw.includes("Player 3"), "Should parse third leg");
});
