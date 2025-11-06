const express = require('express');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegStatic = require('ffmpeg-static');

ffmpeg.setFfmpegPath(ffmpegStatic);

const app = express();
const PORT = process.env.PORT || 3000;

const CAMERA_URL = process.env.CAMERA_URL || 'rtsp://example.com/stream';

app.use(express.static('public'));

app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});

const accessLogs = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const limit = 30;
  const window = 60000;
  
  if (!accessLogs.has(ip)) {
    accessLogs.set(ip, []);
  }
  
  const logs = accessLogs.get(ip).filter(time => now - time < window);
  
  if (logs.length >= limit) {
    return false;
  }
  
  logs.push(now);
  accessLogs.set(ip, logs);
  return true;
}

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get('/stream.m3u8', (req, res) => {
  const ip = req.ip;
  
  if (!checkRateLimit(ip)) {
    return res.status(429).send('Too many requests');
  }

  res.setHeader('Content-Type', 'application/vnd.apple.mpegurl');
  res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  
  const playlistPath = path.join(__dirname, 'hls', 'stream.m3u8');
  
  try {
    res.sendFile(playlistPath);
  } catch (err) {
    res.status(500).send('Stream not available');
  }
});

app.get('/hls/:segment', (req, res) => {
  const ip = req.ip;
  
  if (!checkRateLimit(ip)) {
    return res.status(429).send('Too many requests');
  }

  const filename = req.params.segment;
  if (!filename.match(/^segment-\d+\.ts$/) && filename !== 'stream.m3u8') {
    return res.status(400).send('Invalid segment');
  }

  const segmentPath = path.join(__dirname, 'hls', filename);
  res.sendFile(segmentPath, (err) => {
    if (err) res.status(404).send('Not found');
  });
});

app.get('/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.use((req, res) => {
  res.status(404).send('Not found');
});

function startStream() {
  const hlsDir = path.join(__dirname, 'hls');
  const playlistPath = path.join(hlsDir, 'stream.m3u8');

  console.log('Starting stream from:', CAMERA_URL);

  ffmpeg(CAMERA_URL)
    .inputOptions([
      '-rtsp_transport tcp',
      '-i'
    ])
    .outputOptions([
      '-c:v libx264',
      '-preset veryfast',
      '-maxrate 2500k',
      '-bufsize 5000k',
      '-pix_fmt yuv420p',
      '-c:a aac',
      '-b:a 128k',
      '-f hls',
      '-hls_time 2',
      '-hls_list_size 5',
      '-hls_flags delete_segments',
      '-hls_segment_filename ' + path.join(hlsDir, 'segment-%d.ts')
    ])
    .output(playlistPath)
    .on('start', () => {
      console.log('FFmpeg started');
    })
    .on('error', (err) => {
      console.error('FFmpeg error:', err.message);
      setTimeout(startStream, 5000);
    })
    .on('end', () => {
      console.log('Stream ended');
      setTimeout(startStream, 5000);
    })
    .run();
}

const fs = require('fs');
const hlsDir = path.join(__dirname, 'hls');
if (!fs.existsSync(hlsDir)) {
  fs.mkdirSync(hlsDir, { recursive: true });
}

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
  startStream();
});

process.on('SIGTERM', () => {
  console.log('Shutting down...');
  process.exit(0);
});