import React, { useState, useEffect, useRef } from 'react';
import MicButton from './components/MicButton';
import ResponseBubble from './components/ResponseBubble';
import ChatHistory from './components/ChatHistory';
import { v4 as uuidv4 } from 'uuid';

// Define the backend URL in a constant for easy management
const BACKEND_URL = "http://localhost:8000";

function App() {
  const [isRecording, setIsRecording] = useState(false);
  const [transcript, setTranscript] = useState('');
  const [response, setResponse] = useState(null);
  const [chatHistory, setChatHistory] = useState([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [connectionStatus, setConnectionStatus] = useState('initializing');

  const websocketRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const sessionIdRef = useRef(null);

  useEffect(() => {
    sessionIdRef.current = uuidv4();
    setConnectionStatus('ready');
    console.log('Client session ID created:', sessionIdRef.current);

    return () => {
      cleanup();
    };
  }, []);

  const initializeWebSocket = () => {
    if (!sessionIdRef.current) {
      console.error("Session ID not initialized.");
      setConnectionStatus('error');
      return;
    }

    if (websocketRef.current && websocketRef.current.readyState === WebSocket.OPEN) {
      return;
    }
    
    const wsUrl = `ws://localhost:8000/ws/audio/${sessionIdRef.current}`;
    const ws = new WebSocket(wsUrl);
    
    ws.onopen = () => {
      console.log('WebSocket connected');
      setConnectionStatus('connected');
    };
    
    ws.onmessage = (event) => {
      const data = JSON.parse(event.data);
      
      switch (data.type) {
        case 'recording_started':
          console.log('Recording started on server');
          break;
        case 'processing_complete':
          handleProcessingComplete(data.result);
          break;
        case 'error':
          console.error('Server error:', data.message);
          alert('Server error: ' + data.message);
          setIsProcessing(false);
          setConnectionStatus('error');
          break;
        default:
          break;
      }
    };
    
    ws.onerror = (error) => {
      console.error('WebSocket error:', error);
      setConnectionStatus('error');
    };
    
    ws.onclose = () => {
      console.log('WebSocket disconnected');
      if (connectionStatus !== 'error') {
          setConnectionStatus('ready');
      }
    };
    
    websocketRef.current = ws;
  };

  const handleRecordingStart = async () => {
    try {
      if (connectionStatus === 'error') {
        alert('Connection error. Please reconnect.');
        return;
      }
      
      setIsRecording(true);
      setResponse(null);
      setTranscript('');
      
      initializeWebSocket();
      
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(() => reject(new Error('WebSocket connection timeout')), 5000);
        
        const checkConnection = () => {
          if (websocketRef.current?.readyState === WebSocket.OPEN) {
            clearTimeout(timeout);
            resolve();
          } else if (websocketRef.current?.readyState === WebSocket.CLOSING || websocketRef.current?.readyState === WebSocket.CLOSED) {
            clearTimeout(timeout);
            reject(new Error('WebSocket connection failed to open'));
          } else {
            setTimeout(checkConnection, 100);
          }
        };
        checkConnection();
      });
      
      const stream = await navigator.mediaDevices.getUserMedia({ 
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        } 
      });
      
      const mimeType = 'audio/webm;codecs=opus';
      if (!MediaRecorder.isTypeSupported(mimeType)) {
        alert('Your browser does not support the required audio format.');
        throw new Error('Unsupported mimeType');
      }
      
      const mediaRecorder = new MediaRecorder(stream, { mimeType });
      
      mediaRecorder.onstop = () => {
        stream.getTracks().forEach(track => track.stop());
      };
      
      mediaRecorder.ondataavailable = async (event) => {
        if (event.data.size > 0 && websocketRef.current?.readyState === WebSocket.OPEN) {
          try {
            const arrayBuffer = await event.data.arrayBuffer();
            const base64Data = arrayBufferToBase64(arrayBuffer);
            websocketRef.current.send(JSON.stringify({
              type: 'audio_chunk',
              audio_data: base64Data
            }));
          } catch (error) {
            console.error("Error processing audio chunk:", error);
          }
        }
      };
      
      mediaRecorderRef.current = mediaRecorder;
      
      websocketRef.current.send(JSON.stringify({
        type: 'start_recording'
      }));
      
      mediaRecorder.start(500);
      
    } catch (error) {
      console.error('Failed to start recording:', error);
      alert('Failed to start recording: ' + error.message);
      setIsRecording(false);
      setConnectionStatus('error');
    }
  };

  const handleRecordingStop = async () => {
    setIsRecording(false);
    setIsProcessing(true);
    
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        mediaRecorderRef.current.stop();
    }

    setTimeout(() => {
        if (websocketRef.current?.readyState === WebSocket.OPEN) {
            websocketRef.current.send(JSON.stringify({
                type: 'stop_recording'
            }));
        }
    }, 100);
  };

  const handleProcessingComplete = (result) => {
    try {
      // Create the full, absolute URL for the audio file
      const absoluteAudioUrl = `${BACKEND_URL}${result.audio_url}`;

      const newChatItem = {
        id: uuidv4(),
        userMessage: result.transcription,
        assistantMessage: result.text,
        audioUrl: absoluteAudioUrl, // Use the full URL for chat history
        timestamp: new Date().toISOString()
      };
      
      setTranscript(result.transcription);
      setChatHistory(prev => [...prev, newChatItem]);
      
      // Pass the updated object with the full URL to the response state
      setResponse({
        ...result,
        audio_url: absoluteAudioUrl
      });

      setIsProcessing(false);
      
      if (websocketRef.current) {
        websocketRef.current.close();
        websocketRef.current = null;
      }
      
    } catch (error) {
      console.error('Error handling processing complete:', error);
      setIsProcessing(false);
    }
  };

  const handleReconnect = () => {
    cleanup();
    sessionIdRef.current = uuidv4();
    setConnectionStatus('ready');
    setResponse(null);
    setTranscript('');
    setIsProcessing(false);
    console.log('Reconnected with new session ID:', sessionIdRef.current);
  };

  const cleanup = () => {
    if (websocketRef.current) {
      websocketRef.current.close();
      websocketRef.current = null;
    }
    if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
        mediaRecorderRef.current.stream.getTracks().forEach(track => track.stop());
        mediaRecorderRef.current.stop();
        mediaRecorderRef.current = null;
    }
  };

  const arrayBufferToBase64 = (buffer) => {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return window.btoa(binary);
  };

  const getConnectionStatusText = () => {
    switch (connectionStatus) {
      case 'ready': return 'Ready';
      case 'connected': return 'Connected';
      case 'error': return 'Connection Error';
      default: return 'Initializing...';
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-900 via-purple-900 to-blue-900 flex flex-col items-center justify-center p-4 font-sans">
      <div className="max-w-2xl w-full space-y-6">
        <div className="text-center">
          <h1 className="text-4xl font-bold text-white mb-2">Voice Assistant</h1>
          <p className="text-white/80 mb-2">Click the mic, speak naturally, and get an instant voice response.</p>
          <div className="flex items-center justify-center space-x-2 text-sm text-white/60">
            <span>Status: {getConnectionStatusText()}</span>
          </div>
        </div>

        <ChatHistory chatHistory={chatHistory} />
        
        {isRecording && !isProcessing && <div className="text-center text-white/80">Listening...</div>}
        
        {response && !isProcessing && <ResponseBubble response={response} />}

        {isProcessing && (
          <div className="flex justify-center">
            <div className="bg-white/10 backdrop-blur-sm rounded-full px-6 py-3 text-white">
              <div className="flex items-center space-x-3">
                <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-white"></div>
                <span>Processing...</span>
              </div>
            </div>
          </div>
        )}

        <div className="flex justify-center pt-4">
          <MicButton
            isRecording={isRecording}
            onRecordingStart={handleRecordingStart}
            onRecordingStop={handleRecordingStop}
            disabled={isProcessing || (connectionStatus === 'error' && !isRecording)}
          />
        </div>

        {connectionStatus === 'error' && (
          <div className="text-center">
            <button
              onClick={handleReconnect}
              className="bg-red-500 hover:bg-red-600 text-white font-semibold px-4 py-2 rounded-lg transition-colors"
            >
              Reconnect
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export default App;