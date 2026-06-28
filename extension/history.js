// history.js — LectureMate v2.0 + Spaced Repetition
document.addEventListener("DOMContentLoaded", () => {
    let allNotes = [];      // flat: { note, title, videoId, storageKey }
    let filteredNotes = [];
    let fcIndex = 0;
    let fcFlipped = false;
    let currentMode = 'notes';

    const notesContainer  = document.getElementById("notes-container");
    const loading         = document.getElementById("loading");
    const emptyState      = document.getElementById("empty-state");
    const searchInput     = document.getElementById("search-input");
    const noteCountEl     = document.getElementById("note-count");
    const dueBadge        = document.getElementById("due-badge");
    const flashcardView   = document.getElementById("flashcard-view");
    const reviewView      = document.getElementById("review-view");
    const reviewBody      = document.getElementById("review-body");

    // Mode buttons
    document.getElementById("btn-notes-view").addEventListener("click",  () => switchMode('notes'));
    document.getElementById("btn-flash-view").addEventListener("click",  () => switchMode('flashcard'));
    document.getElementById("btn-review-view").addEventListener("click", () => switchMode('review'));
    document.getElementById("due-badge").addEventListener("click",       () => switchMode('review'));

    // Search
    searchInput.addEventListener("input", () => applyFilter(searchInput.value.trim().toLowerCase()));

    // Exports
    document.getElementById("btn-export-md").addEventListener("click",   exportMarkdown);
    document.getElementById("btn-export-json").addEventListener("click", exportJSON);
    document.getElementById("btn-export-anki").addEventListener("click", exportAnki);
    document.getElementById("btn-import-json").addEventListener("click", () => document.getElementById("json-file-input").click());
    document.getElementById("json-file-input").addEventListener("change", importJSON);

    // Flashcard nav
    document.getElementById("fc-prev").addEventListener("click",          () => navigateFC(-1));
    document.getElementById("fc-next").addEventListener("click",          () => navigateFC(1));
    document.getElementById("flashcard-wrapper").addEventListener("click", flipCard);
    document.addEventListener("keydown", (e) => {
        if (currentMode === 'flashcard') {
            if (e.key === "ArrowRight") navigateFC(1);
            if (e.key === "ArrowLeft")  navigateFC(-1);
            if (e.key === " ")          { e.preventDefault(); flipCard(); }
        }
    });

    loadLocalNotes();

    // ── SM-2 Algorithm ────────────────────────────────────────────────────────

    /**
     * Update a note's SM-2 metadata in-place.
     * @param {Object} note  - note object (modified in-place)
     * @param {number} q     - quality: 1=Hard, 3=Good, 5=Easy
     */
    function sm2Update(note, q) {
        if (!note.sm2) {
            note.sm2 = { repetitions: 0, easiness: 2.5, interval: 1, nextReview: Date.now() };
        }
        const s = note.sm2;

        // Always update easiness (including on Hard)
        s.easiness = Math.max(1.3, s.easiness + 0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));

        if (q >= 3) {
            if (s.repetitions === 0)      s.interval = 1;
            else if (s.repetitions === 1) s.interval = 6;
            else                          s.interval = Math.round(s.interval * s.easiness);
            s.repetitions += 1;
        } else {
            // Failed — reset repetitions and interval but keep easiness penalty
            s.repetitions = 0;
            s.interval = 1;
        }

        const msPerDay = 86400000;
        s.nextReview = Date.now() + s.interval * msPerDay;
    }

    function isDue(note) {
        if (!note.sm2) return true;   // never reviewed = always due
        return Date.now() >= note.sm2.nextReview;
    }

    function getDueNotes() {
        return allNotes.filter(({ note }) => isDue(note));
    }

    function dueCountText(count) {
        return count > 0 ? `📅 ${count} card${count !== 1 ? 's' : ''} due` : '';
    }

    function refreshDueBadge() {
        const count = getDueNotes().length;
        dueBadge.style.display = count > 0 ? 'inline-block' : 'none';
        dueBadge.textContent = dueCountText(count);
        chrome.runtime.sendMessage({ command: 'updateBadge', count }).catch(() => {});
    }

    // ── Data Loading ──────────────────────────────────────────────────────────

    function loadLocalNotes() {
        chrome.storage.local.get(null, (data) => {
            loading.style.display = 'none';

            const videoKeys = Object.keys(data).filter(k => k !== 'aiTutorEnabled');
            if (videoKeys.length === 0) {
                emptyState.style.display = 'block';
                return;
            }

            allNotes = [];
            const collections = videoKeys
                .map(k => data[k])
                .filter(c => c && c.sections)
                .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

            collections.forEach(col => {
                col.sections.forEach(note => {
                    allNotes.push({
                        note,
                        title: col.title || 'Untitled Video',
                        videoId: col.videoId,
                        storageKey: col.videoId
                    });
                });
            });

            noteCountEl.textContent = `${allNotes.length} note${allNotes.length !== 1 ? 's' : ''}`;
            filteredNotes = [...allNotes];
            refreshDueBadge();
            renderStatsBar(allNotes, videoKeys.length);
            renderNotes();
        });
    }

    /** Persist SM-2 changes back to storage — uses UUID as stable key, falls back to topic+timestamp */
    function persistNote(entry) {
        chrome.storage.local.get([entry.storageKey], (data) => {
            const col = data[entry.storageKey];
            if (!col || !col.sections) return;
            const idx = col.sections.findIndex(n =>
                (entry.note.uuid && n.uuid === entry.note.uuid) ||
                (n.topic === entry.note.topic && n.timestamp === entry.note.timestamp)
            );
            if (idx !== -1) {
                col.sections[idx] = entry.note;
                col.updatedAt = Date.now();
                chrome.storage.local.set({ [entry.storageKey]: col });
            }
        });
    }

    // ── Stats Bar ────────────────────────────────────────────────────────────

    function renderStatsBar(notes, videoCount) {
        const statsBar = document.getElementById('stats-bar');
        if (!statsBar) return;
        const now = Date.now();
        const dueCount = notes.filter(({ note }) => !note.sm2 || now >= note.sm2.nextReview).length;
        const diffCounts = {};
        notes.forEach(({ note }) => { if (note.difficulty) diffCounts[note.difficulty] = (diffCounts[note.difficulty] || 0) + 1; });
        const topDiff = Object.entries(diffCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || '—';

        document.getElementById('sb-notes').textContent  = notes.length;
        document.getElementById('sb-videos').textContent = videoCount;
        document.getElementById('sb-due').textContent    = dueCount;
        document.getElementById('sb-diff').textContent   = topDiff;
        statsBar.style.display = 'flex';
    }

    function applyFilter(query) {
        if (!query) {
            filteredNotes = [...allNotes];
        } else {
            filteredNotes = allNotes.filter(({ note, title }) => {
                const haystack = [
                    note.topic, note.keyIdea, note.explanation,
                    note.example, title, ...(note.tags || [])
                ].join(' ').toLowerCase();
                return haystack.includes(query);
            });
        }
        renderNotes();
        if (currentMode === 'flashcard') { fcIndex = 0; fcFlipped = false; renderFlashcard(); }
    }

    // ── Notes View ────────────────────────────────────────────────────────────

    function renderNotes() {
        notesContainer.innerHTML = '';
        if (filteredNotes.length === 0) {
            notesContainer.innerHTML = '<div style="text-align:center;color:#aaa;margin-top:40px;">No notes match your search.</div>';
            return;
        }

        const DIFF_COLORS = { 'Beginner': '#2e7d32', 'Intermediate': '#e65100', 'Advanced': '#b71c1c' };

        filteredNotes.forEach((entry, i) => {
            const { note, title, videoId } = entry;
            const card = document.createElement('div');
            card.className = 'note-card';

            const youtubeLink = `https://www.youtube.com/watch?v=${videoId}&t=${parseTs(note.timestamp)}s`;
            const diffColor = DIFF_COLORS[note.difficulty] || '#555';
            const tagsHtml = (note.tags || []).map(t => `<span class="badge-tag">${t}</span>`).join('');

            // SM-2 due/reviewed badge
            let sm2Html = '';
            if (isDue(note)) {
                sm2Html = `<span class="badge-due">📅 Due</span>`;
            } else if (note.sm2 && note.sm2.repetitions > 0) {
                const days = Math.round((note.sm2.nextReview - Date.now()) / 86400000);
                sm2Html = `<span class="badge-reviewed">✓ Review in ${days}d</span>`;
            }

            card.innerHTML = `
                <div class="note-header">
                    <div class="note-header-left">
                        <h2 class="note-topic">${note.topic}</h2>
                        <div class="note-meta">
                            <span class="badge-ts">${note.timestamp}</span>
                            ${note.difficulty ? `<span class="badge-diff" style="background:${diffColor}">${note.difficulty}</span>` : ''}
                            ${tagsHtml}
                            ${sm2Html}
                            <span class="badge-video">📺 ${title}</span>
                        </div>
                    </div>
                    <div style="display:flex;gap:8px;align-items:flex-start;flex-shrink:0;">
                        <a href="${youtubeLink}" target="_blank" class="jump-btn">▶ Jump to Moment</a>
                        <button class="note-delete-btn" data-idx="${i}">✕</button>
                    </div>
                </div>
                <div class="note-key-idea">${note.keyIdea}</div>
                <div class="note-explanation">${note.explanation}</div>
                <div class="note-example">💡 Example: ${note.example}</div>
            `;

            card.querySelector('.note-delete-btn').addEventListener('click', (e) => {
                e.stopPropagation();
                deleteNote(i);
            });

            notesContainer.appendChild(card);
        });
    }

    function deleteNote(filteredIdx) {
        const entry = filteredNotes[filteredIdx];
        const allIdx = allNotes.findIndex(n => n === entry);
