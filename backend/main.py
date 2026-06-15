import os
import json
import faiss
import pickle
import numpy as np
import logging
import time
from pathlib import Path
from collections import OrderedDict
from contextlib import asynccontextmanager
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from typing import List, Dict, Optional, AsyncGenerator
from youtube_transcript_api import YouTubeTranscriptApi
from sentence_transformers import SentenceTransformer
from openai import AsyncOpenAI
from dotenv import load_dotenv

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(name)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger("LectureMateAPI")

load_dotenv()

# Persistent cache directory
CACHE_DIR = Path("cache")
CACHE_DIR.mkdir(exist_ok=True)

# Setup embedding model
_model_load_start = time.time()
logger.info("Loading SentenceTransformer model (all-MiniLM-L6-v2)...")
embedder = SentenceTransformer('all-MiniLM-L6-v2')
logger.info(f"Model loaded in {time.time() - _model_load_start:.1f}s")

# In-memory LRU cache on top of disk cache
MAX_CACHE_SIZE = 50
video_cache = OrderedDict()

# OpenAI / compatible LLM client
client = AsyncOpenAI(
    api_key=os.getenv("LLM_API_KEY", "dummy_key"),
    base_url=os.getenv("LLM_BASE_URL", "https://api.openai.com/v1")
)
LLM_MODEL = os.getenv("LLM_MODEL", "gpt-4o-mini")


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("━" * 50)
    logger.info("  LectureMate API v2.1 — ready on http://0.0.0.0:8000")
    logger.info("━" * 50)
    yield
    logger.info("Shutting down LectureMate API...")

app = FastAPI(title="LectureMate API", version="2.1.0", lifespan=lifespan)

# CORS — restrict to localhost origins in all environments
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:8000",
        "http://127.0.0.1:8000",
        # Chrome extensions use a special origin; wildcard needed for extension requests
        "*",
    ],
    allow_credentials=True,
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)


# ── Health & Stats ─────────────────────────────────────────────────────────────

@app.get("/health")
async def health_check():
    return {"status": "ok", "message": "LectureMate API v2.1 is running"}


@app.get("/stats")
async def get_stats():
    """Return stats about the local disk cache for the popup UI."""
    cached_files = list(CACHE_DIR.glob("*.faiss"))
    total_videos = len(cached_files)
    total_size_mb = sum(f.stat().st_size for f in CACHE_DIR.iterdir() if f.is_file()) / (1024 * 1024)
    return {
        "cached_videos": total_videos,
        "cache_size_mb": round(total_size_mb, 2),
        "model": "all-MiniLM-L6-v2",
        "llm": LLM_MODEL,
    }


# ── Pydantic Models ────────────────────────────────────────────────────────────

class ExplainRequest(BaseModel):
    video_id: str
    timestamp: float
    context: str
    user_question: str
    chat_history: Optional[List[Dict[str, str]]] = []


class ExplainResponse(BaseModel):
    explanation: str


class ChatRequest(BaseModel):
    video_id: str
    note: Dict                          # full note object for context
    user_message: str
    chat_history: Optional[List[Dict[str, str]]] = []


class QuizRequest(BaseModel):
    video_id: str
