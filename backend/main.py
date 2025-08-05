import uvicorn
import os
import tempfile
import uuid
import traceback
import asyncio
import base64
from pathlib import Path
from typing import List
from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
import json

from deepgram import (
    DeepgramClient,
    PrerecordedOptions,
    SpeakOptions,
)
import google.generativeai as genai
from dotenv import load_dotenv

load_dotenv()

app = FastAPI(title="Voice Assistant API", version="2.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

DEEPGRAM_API_KEY = os.getenv("DEEPGRAM_API_KEY")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY")

if not DEEPGRAM_API_KEY or not GEMINI_API_KEY:
    raise ValueError("API keys for Deepgram and Gemini must be set in .env file")

deepgram = DeepgramClient(DEEPGRAM_API_KEY)
genai.configure(api_key=GEMINI_API_KEY)

STATIC_DIR = Path("static")
STATIC_DIR.mkdir(exist_ok=True)
app.mount("/static", StaticFiles(directory="static"), name="static")


class AudioSession:
    def __init__(self, session_id: str):
        self.session_id = session_id
        self.audio_chunks: List[bytes] = []
        self.is_recording = False

audio_sessions = {}

@app.websocket("/ws/audio/{session_id}")
async def websocket_audio_endpoint(websocket: WebSocket, session_id: str):
    await websocket.accept()
    print(f"Client connected with session_id: {session_id}")
    session = AudioSession(session_id)
    audio_sessions[session_id] = session
    try:
        while True:
            message = await websocket.receive_text()
            data = json.loads(message)
            message_type = data.get("type")
            if message_type == "start_recording":
                session.is_recording = True
                session.audio_chunks = []
                await websocket.send_text(json.dumps({"type": "recording_started", "session_id": session_id}))
                print(f"[{session_id}] Started recording.")
            elif message_type == "audio_chunk":
                if session.is_recording and "audio_data" in data:
                    try:
                        audio_data = base64.b64decode(data["audio_data"])
                        session.audio_chunks.append(audio_data)
                    except Exception as e:
                        print(f"[{session_id}] Error decoding audio chunk: {e}")
            elif message_type == "stop_recording":
                session.is_recording = False
                print(f"[{session_id}] Stopped recording. Processing audio...")
                try:
                    result = await process_audio_session(session)
                    await websocket.send_text(json.dumps({"type": "processing_complete", "result": result}))
                except Exception as e:
                    print(f"[{session_id}] Error during audio processing: {e}")
                    await websocket.send_text(json.dumps({"type": "error", "message": f"Error processing audio: {str(e)}"}))
                break
    except WebSocketDisconnect:
        print(f"[{session_id}] WebSocket disconnected.")
    except Exception as e:
        print(f"[{session_id}] WebSocket error: {e}")
    finally:
        if session_id in audio_sessions:
            del audio_sessions[session_id]
            print(f"[{session_id}] Session cleaned up.")


async def process_audio_session(session: AudioSession):
    """Transcribes, generates a response, and converts it to speech."""
    try:
        if not session.audio_chunks:
            raise ValueError("No audio data received.")

        full_audio_data = b"".join(session.audio_chunks)
        print(f"[{session.session_id}] Total audio size: {len(full_audio_data)} bytes")

        payload = {"buffer": full_audio_data}
        options = PrerecordedOptions(
            model="nova-2",
            smart_format=True,
            punctuate=True,
            language="en-US"
        )
        dg_response = deepgram.listen.rest.v("1").transcribe_file(payload, options)
        
        try:
            transcription = dg_response.results.channels[0].alternatives[0].transcript
        except (IndexError, AttributeError, KeyError):
            transcription = ""

        if not transcription.strip():
            raise ValueError("Transcription is empty. No speech detected.")
            
        print(f"[{session.session_id}] Transcription: '{transcription}'")
        model = genai.GenerativeModel("gemini-2.5-flash")
        system_prompt = (
            "You are a friendly and conversational AI voice assistant. "
            "Keep your responses concise and natural for a voice-based interaction. "
            "Avoid lists, markdown, or complex formatting."
        )
        gemini_response = model.generate_content(f"{system_prompt}\n\nUser said: {transcription}")
        llm_response_text = gemini_response.text
        print(f"[{session.session_id}] LLM Response: '{llm_response_text}'")
        
        tts_payload = {"text": llm_response_text}
        speak_options = SpeakOptions(
            model="aura-asteria-en",
            encoding="mp3",
        )
        
        filename = f"{uuid.uuid4()}.mp3"
        filepath = STATIC_DIR / filename
        response = deepgram.speak.rest.v("1").save(str(filepath), tts_payload, speak_options)
        print(f"[{session.session_id}] TTS API response: {response}")
        print(f"[{session.session_id}] Saved TTS audio to {filepath}")

        return {
            "transcription": transcription,
            "text": llm_response_text,
            "audio_url": f"/static/{filename}",
            "session_id": session.session_id
        }

    except Exception as e:
        print(f"[{session.session_id}] Error in processing pipeline: {e}")
        print(traceback.format_exc())
        raise e

if __name__ == "__main__":
    uvicorn.run("main:app", host="0.0.0.0", port=8000)