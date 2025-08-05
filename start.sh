#!/bin/bash

# Voice Assistant Startup Script

echo "🎤 Starting Voice Assistant..."

# Check if .env file exists
if [ ! -f .env ]; then
    echo "⚠️  Warning: .env file not found!"
    echo "Please copy env.example to .env and add your API keys:"
    echo "cp env.example .env"
    echo ""
    echo "Required API keys:"
    echo "- DEEPGRAM_API_KEY (get from https://console.deepgram.com/)"
    echo "- GEMINI_API_KEY (get from https://makersuite.google.com/app/apikey)"
    echo ""
fi

# Install frontend dependencies if node_modules doesn't exist
if [ ! -d "node_modules" ]; then
    echo "📦 Installing frontend dependencies..."
    npm install
fi

# Install backend dependencies if needed
if [ ! -d "backend/__pycache__" ]; then
    echo "🐍 Installing backend dependencies..."
    pip install -r requirements.txt
fi

# Create static directory if it doesn't exist
mkdir -p static

echo "🚀 Starting backend server..."
cd backend
python main.py &
BACKEND_PID=$!

echo "⏳ Waiting for backend to start..."
sleep 3

echo "🌐 Starting frontend server..."
cd ..
npm run dev &
FRONTEND_PID=$!

echo ""
echo "✅ Voice Assistant is starting up!"
echo "📱 Frontend: http://localhost:3000"
echo "🔧 Backend: http://localhost:8000"
echo ""
echo "Press Ctrl+C to stop both servers"

# Wait for user to stop
trap "echo '🛑 Stopping servers...'; kill $BACKEND_PID $FRONTEND_PID; exit" INT
wait 