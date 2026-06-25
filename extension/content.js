/**
 * LectureMate — v2.1
 * Sidebar content script for YouTube lecture analysis.
 */

// ── Configuration ─────────────────────────────────────────────────────────────

let BACKEND_URL = 'http://localhost:8000';

chrome.storage.sync.get(['backendUrl'], (res) => {
    if (res.backendUrl) BACKEND_URL = res.backendUrl;
});

chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && changes.backendUrl) {
        BACKEND_URL = changes.backendUrl.newValue || 'http://localhost:8000';
    }
});

// ── State ─────────────────────────────────────────────────────────────────────

let state = {
    isEnabled: false,
    videoId: null,
    timestamp: 0,
    videoElement: null,
    notes: [],
    title: "Video Notes"
};

let overlayBtn = null;
let panel = null;
let healthFailCount = 0;
let healthIntervalId = null;

const noteChatHistory = {};

// ── Bootstrap ─────────────────────────────────────────────────────────────────

chrome.storage.local.get(["aiTutorEnabled"], (res) => {
    state.isEnabled = !!res.aiTutorEnabled;
    startObserver();
});

chrome.runtime.onMessage.addListener((req) => {
    if (req.command === "toggleTutor") {
        state.isEnabled = req.enabled;
        if (!state.isEnabled) hideAllUI();
        else recheckState();
    }
    if (req.command === "triggerExplain") {
        if (state.isEnabled && state.videoElement) { hideOverlay(); openSidebar(); }
    }
});

document.addEventListener('keydown', (e) => {
    if (e.altKey && e.key === 'e' && state.isEnabled && state.videoElement) {
        e.preventDefault();
        hideOverlay();
        openSidebar();
    }
});

function startObserver() {
    const observer = new MutationObserver(() => {
        const vid = document.querySelector('video.video-stream.html5-main-video');
        if (vid && vid !== state.videoElement) {
            state.videoElement = vid;
            state.videoElement.addEventListener('pause', handlePause);
            state.videoElement.addEventListener('play', () => hideOverlay());
            recheckState();
            loadSavedNotes();
        }
    });
    observer.observe(document.body, { childList: true, subtree: true });
}

function recheckState() {
    if (state.isEnabled && state.videoElement?.paused) handlePause();
}

function loadSavedNotes() {
    state.videoId = new URLSearchParams(window.location.search).get('v');
    if (!state.videoId) return;
    chrome.storage.local.get([state.videoId], (res) => {
        const data = res[state.videoId];
        state.notes = data?.sections || [];
        state.title = data?.title || "Video Notes";
        if (state.notes.length > 0) { refreshPanel(true); updateBadge(); }
    });
}

function handlePause() {
    if (!state.isEnabled) return;
    state.videoId = new URLSearchParams(window.location.search).get('v');
    if (!state.videoId) return;
    state.timestamp = state.videoElement.currentTime;
    showOverlay();
}

// ── Toast System ──────────────────────────────────────────────────────────────

function showToast(message, type = 'error') {
    const existing = document.getElementById('edu-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'edu-toast';
    toast.className = `edu-toast edu-toast-${type}`;
    toast.innerText = message;

    (panel || document.body).appendChild(toast);
    setTimeout(() => toast.classList.add('edu-toast-visible'), 10);
    setTimeout(() => {
        toast.classList.remove('edu-toast-visible');
        setTimeout(() => toast.remove(), 300);
    }, 3500);
}

// ── Overlay ───────────────────────────────────────────────────────────────────

function showOverlay() {
    if (!overlayBtn) {
        overlayBtn = document.createElement('div');
        overlayBtn.className = 'edunation-button-overlay';
        overlayBtn.innerText = '✨ Explain this moment';
        const container = document.querySelector('.html5-video-player') ||
                          document.querySelector('#movie_player') || document.body;
        container.appendChild(overlayBtn);
        overlayBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            hideOverlay();
            openSidebar();
        });
    }
    healthFailCount = 0;
    overlayBtn.style.display = 'block';
    if (!healthIntervalId) healthIntervalId = setInterval(checkHealth, 5000);
    checkHealth();
}

async function checkHealth() {
    if (!overlayBtn || !state.isEnabled) return;
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2000);
        const r = await fetch(`${BACKEND_URL}/health`, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (r.ok) {
            healthFailCount = 0;
            overlayBtn.innerText = '✨ Explain this moment';
            overlayBtn.style.background = '';
            overlayBtn.style.opacity = '1';
        } else throw new Error();
    } catch {
        healthFailCount++;
        if (healthFailCount <= 3) {
            overlayBtn.innerText = '🔄 Connecting…';
            overlayBtn.style.opacity = '0.75';
        } else {
            overlayBtn.innerText = '⚠️ Backend Offline';
            overlayBtn.style.background = 'rgba(180,0,0,0.65)';
            overlayBtn.style.opacity = '1';
        }
    }
}

function hideOverlay() {
    if (overlayBtn) overlayBtn.style.display = 'none';
    if (healthIntervalId) { clearInterval(healthIntervalId); healthIntervalId = null; }
}

// ── Sidebar ───────────────────────────────────────────────────────────────────

function openSidebar(silent = false) {
    if (!panel) {
        panel = document.createElement('div');
        panel.id = 'edunation-panel';
        panel.innerHTML = `
            <div id="edunation-header">
                <span>📚 Study Timeline</span>
                <span id="edunation-close">&times;</span>
            </div>
            <div id="edunation-body"></div>
            <div id="edunation-footer">
                <input id="edunation-question" type="text" placeholder="Ask a specific question… (or leave blank to summarize)" />
                <div id="edunation-footer-btns">
                    <button id="edunation-btn-generate">✨ Analyze Concept</button>
                    <button id="edunation-btn-quiz" title="Generate quiz from your notes">🧪 Test Me</button>
                    <div id="edunation-export-btns">
                        <button id="edunation-btn-pdf" title="Export PDF">📄 PDF</button>
                        <button id="edunation-btn-md" title="Export Markdown">📝 MD</button>
                        <button id="edunation-btn-json" title="Export JSON">💾 JSON</button>
                        <button id="edunation-btn-anki" title="Export Anki CSV">🃏 Anki</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(panel);

        document.getElementById('edunation-close').onclick = () => { panel.style.display = 'none'; };
        document.getElementById('edunation-btn-generate').onclick = generateNote;
        document.getElementById('edunation-btn-quiz').onclick = startQuiz;
        document.getElementById('edunation-btn-pdf').onclick = exportPDF;
        document.getElementById('edunation-btn-md').onclick = exportMarkdown;
        document.getElementById('edunation-btn-json').onclick = exportJSON;
        document.getElementById('edunation-btn-anki').onclick = exportAnki;
    }
    if (!silent) panel.style.display = 'flex';
    refreshPanel();
}

// ── Panel Rendering ───────────────────────────────────────────────────────────

const TAGS = ['#important', '#confusing', '#review'];
const DIFFICULTY_COLORS = {
    'Beginner': '#2e7d32',
    'Intermediate': '#e65100',
    'Advanced': '#b71c1c'
};

function escapeHtml(str) {
    return String(str || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function refreshPanel() {
    const list = document.getElementById('edunation-body');
    if (!list) return;
    if (state.notes.length === 0) {
        list.innerHTML = '<div class="edunation-empty">No notes yet.<br>Pause the video and click <strong>Analyze Concept</strong> to start.</div>';
        return;
    }
    list.innerHTML = '';
    [...state.notes]
        .sort((a, b) => parseTs(a.timestamp) - parseTs(b.timestamp))
        .forEach(n => list.appendChild(buildNoteCard(n)));
    list.scrollTop = list.scrollHeight;
}

function buildNoteCard(note) {
    const el = document.createElement('div');
    el.className = 'note-card';
    el.dataset.uuid = note.uuid || '';
    const diffColor = DIFFICULTY_COLORS[note.difficulty] || '#555';
    const tagsHtml = TAGS.map(tag => {
        const active = (note.tags || []).includes(tag);
        return `<span class="note-tag${active ? ' active' : ''}" data-tag="${tag}">${tag}</span>`;
    }).join('');

    el.innerHTML = `
        <div class="note-card-top">
            <div class="note-meta-row">
                <span class="note-timestamp">${escapeHtml(note.timestamp)}</span>
                ${note.difficulty ? `<span class="note-difficulty" style="background:${diffColor}">${escapeHtml(note.difficulty)}</span>` : ''}
                <button class="note-delete-btn" title="Delete note">✕</button>
            </div>
            <div class="note-topic" contenteditable="true" data-field="topic">${escapeHtml(note.topic)}</div>
            <div class="note-key-idea" contenteditable="true" data-field="keyIdea">${escapeHtml(note.keyIdea)}</div>
            <div class="note-explanation" contenteditable="true" data-field="explanation">${escapeHtml(note.explanation)}</div>
            <div class="note-example">💡 ${escapeHtml(note.example)}</div>
        </div>
        <div class="note-tags-row">${tagsHtml}</div>
        <div class="note-chat-section">
            <button class="note-chat-toggle">💬 Ask a follow-up</button>
            <div class="note-chat-area" style="display:none">
                <div class="chat-messages"></div>
                <div class="chat-input-row">
                    <input type="text" class="chat-input" placeholder="Ask anything about this concept…" />
                    <button class="chat-send-btn">Send</button>
                </div>
            </div>
        </div>
    `;

    el.querySelector('.note-card-top').addEventListener('click', (e) => {
        if (e.target.getAttribute('contenteditable') === 'true') return;
        if (state.videoElement) { state.videoElement.currentTime = parseTs(note.timestamp); state.videoElement.play(); }
    });

    el.querySelector('.note-delete-btn').addEventListener('click', (e) => { e.stopPropagation(); deleteNote(note.uuid); });

    el.querySelectorAll('[contenteditable="true"]').forEach(field => {
        field.addEventListener('blur', () => {
            const target = state.notes.find(n => n.uuid === note.uuid);
            if (target) { target[field.dataset.field] = field.innerText.trim(); saveNotes(); }
        });
        field.addEventListener('click', (e) => e.stopPropagation());
    });

    el.querySelectorAll('.note-tag').forEach(tagEl => {
        tagEl.addEventListener('click', (e) => { e.stopPropagation(); toggleTag(note.uuid, tagEl.dataset.tag, tagEl); });
    });

    const chatToggle = el.querySelector('.note-chat-toggle');
    const chatArea = el.querySelector('.note-chat-area');
    chatToggle.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = chatArea.style.display !== 'none';
        chatArea.style.display = isOpen ? 'none' : 'flex';
        if (!isOpen) restoreChatHistory(note, el.querySelector('.chat-messages'));
    });

    const chatInput = el.querySelector('.chat-input');
    const chatSendFn = () => sendChatMessage(note, chatInput, el.querySelector('.chat-messages'));
    el.querySelector('.chat-send-btn').addEventListener('click', chatSendFn);
    chatInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') chatSendFn(); });

    return el;
}

// ── Chat (SSE Streaming) ──────────────────────────────────────────────────────

function restoreChatHistory(note, messagesEl) {
    const history = note.chatHistory || [];
    messagesEl.innerHTML = '';
    history.forEach(msg => {
        const bubble = document.createElement('div');
        bubble.className = msg.role === 'user' ? 'chat-bubble user-bubble' : 'chat-bubble ai-bubble';
        bubble.innerText = msg.content;
        messagesEl.appendChild(bubble);
