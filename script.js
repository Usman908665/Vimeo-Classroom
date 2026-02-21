// Get Meeting ID & Role from URL
const urlParams = new URLSearchParams(window.location.search);
const ROOM_ID = urlParams.get('id');
const IS_HOST = urlParams.get('host') === 'true';

if (!ROOM_ID) {
    window.location.href = 'index.html';
}

document.getElementById('meetingIdDisplay').innerText = `Meeting ID: ${ROOM_ID}`;

const videoGrid = document.getElementById('videoGrid');
const micBtn = document.getElementById('micBtn');
const cameraBtn = document.getElementById('cameraBtn');
const leaveBtn = document.getElementById('leaveBtn');
const localVideo = document.getElementById('localVideo');

let myStream;
let myPeer;
const peers = {}; // Stores Call objects
const connections = {}; // Stores DataConnection objects (for discovery)
let activeParticipants = []; // Host's list of peer IDs

// --- 1. Initialize PeerJS ---
// Explicitly use PeerJS Cloud Server with Google STUN servers for NAT traversal
const peerConfig = {
    secure: true,
    config: {
        'iceServers': [
            { urls: 'stun:stun.l.google.com:19302' },
            { urls: 'stun:stun1.l.google.com:19302' },
            { urls: 'stun:stun2.l.google.com:19302' }
        ]
    }
};

const myId = IS_HOST ? ROOM_ID : undefined;
myPeer = new Peer(myId, peerConfig);

// --- 2. Access Media Devices ---
navigator.mediaDevices.getUserMedia({
    video: true,
    audio: true
}).then(stream => {
    myStream = stream;
    addVideoStream(localVideo, stream, "You");

    // Handle Incoming Calls (Video/Audio)
    myPeer.on('call', call => {
        console.log(`Receiving call from: ${call.peer}`);
        call.answer(stream);
        const video = document.createElement('video');
        video.setAttribute('data-peer', call.peer);
        call.on('stream', userVideoStream => {
            addVideoStream(video, userVideoStream, "Participant");
        });
        peers[call.peer] = call;

        call.on('close', () => removePeerUI(call.peer));
        call.on('error', () => removePeerUI(call.peer));
    });

    // Handle Incoming Data Connections (Signaling)
    myPeer.on('connection', conn => {
        console.log(`New data connection from: ${conn.peer}`);
        setupDataConnection(conn);
    });

    // Handle Successful Local Initialization
    myPeer.on('open', id => {
        console.log('My authenticated peer ID is: ' + id);

        if (!IS_HOST) {
            // GUEST: Initiate connection to the Host
            connectToHost(ROOM_ID, stream);
        } else {
            // HOST: Add self to active participants list
            if (!activeParticipants.includes(id)) {
                activeParticipants.push(id);
            }
        }
    });

    myPeer.on('error', err => {
        console.error('PeerJS Critical Error:', err.type, err);
        if (err.type === 'unavailable-id' && IS_HOST) {
            alert('Meeting ID already active. Joining as participant instead.');
            window.location.href = `meet.html?id=${ROOM_ID}`;
        }
        if (err.type === 'peer-dotnet-found') {
            console.warn('Could not find host. Retrying in 3s...');
            setTimeout(() => { if (!IS_HOST) connectToHost(ROOM_ID, myStream); }, 3000);
        }
    });
});

// --- 3. Connectivity & Signaling Logic ---

function connectToHost(hostId, stream) {
    if (!hostId) return;
    console.log(`Attempting to dial Host: ${hostId}`);

    // 3a. Start Video Call to Host
    const call = myPeer.call(hostId, stream);
    if (call) {
        const video = document.createElement('video');
        video.setAttribute('data-peer', hostId);
        call.on('stream', userVideoStream => {
            addVideoStream(video, userVideoStream, "Host");
        });
        peers[hostId] = call;
        call.on('close', () => removePeerUI(hostId));
    }

    // 3b. Establish Data Connection for Peer Discovery
    const conn = myPeer.connect(hostId);
    if (conn) {
        setupDataConnection(conn);
    }
}

function setupDataConnection(conn) {
    connections[conn.peer] = conn;

    conn.on('open', () => {
        console.log(`Signaling channel open with: ${conn.peer}`);

        if (IS_HOST) {
            // HOST: Track new participant and broadcast whole list
            if (!activeParticipants.includes(conn.peer)) {
                activeParticipants.push(conn.peer);
            }
            broadcastPeerList();
        }
    });

    conn.on('data', data => {
        if (data.type === 'peer-list') {
            // GUEST: Received list of participants from Host
            console.log('Discovery: Received active peers from host:', data.peers);
            data.peers.forEach(peerId => {
                // Call anyone we aren't already connected to (Mashing the mesh)
                if (peerId !== myPeer.id && !peers[peerId]) {
                    connectToOtherParticipant(peerId, myStream);
                }
            });
        }
    });

    conn.on('close', () => {
        console.log(`Connection closed: ${conn.peer}`);
        handlePeerDisconnect(conn.peer);
    });

    conn.on('error', () => handlePeerDisconnect(conn.peer));
}

function connectToOtherParticipant(peerId, stream) {
    console.log(`Discovery: Dialing participant ${peerId}`);
    const call = myPeer.call(peerId, stream);
    if (call) {
        const video = document.createElement('video');
        video.setAttribute('data-peer', peerId);
        call.on('stream', userVideoStream => {
            addVideoStream(video, userVideoStream, "Participant");
        });
        peers[peerId] = call;
        call.on('close', () => removePeerUI(peerId));
    }
}

function broadcastPeerList() {
    console.log('Host: Broadcasting updated participant list:', activeParticipants);
    Object.values(connections).forEach(conn => {
        if (conn.open) {
            conn.send({
                type: 'peer-list',
                peers: activeParticipants
            });
        }
    });
}

function handlePeerDisconnect(peerId) {
    if (IS_HOST) {
        activeParticipants = activeParticipants.filter(id => id !== peerId);
        broadcastPeerList();
    }
    removePeerUI(peerId);
    delete connections[peerId];
    delete peers[peerId];
}

// --- 4. UI Rendering Helpers ---

function addVideoStream(video, stream, label) {
    video.srcObject = stream;
    video.addEventListener('loadedmetadata', () => {
        video.play();
    });

    // Prevent duplicate video wrappers for same stream
    const existingWrapper = videoGrid.querySelector(`[data-peer-wrapper="${video.getAttribute('data-peer') || 'local'}"]`);
    if (existingWrapper) return;

    const wrapper = document.createElement('div');
    wrapper.classList.add('video-wrapper');
    const peerId = video.getAttribute('data-peer') || 'local';
    wrapper.setAttribute('data-peer-wrapper', peerId);

    wrapper.appendChild(video);

    const nameTag = document.createElement('div');
    nameTag.classList.add('peer-name');
    nameTag.innerText = label;
    wrapper.appendChild(nameTag);

    videoGrid.append(wrapper);
}

function removePeerUI(peerId) {
    const wrapper = videoGrid.querySelector(`[data-peer-wrapper="${peerId}"]`);
    if (wrapper) {
        wrapper.style.opacity = '0';
        setTimeout(() => wrapper.remove(), 300);
    }
}

// --- 5. Controls Logic ---

micBtn.addEventListener('click', () => {
    const enabled = myStream.getAudioTracks()[0].enabled;
    myStream.getAudioTracks()[0].enabled = !enabled;
    micBtn.innerHTML = `<span class="material-icons">${!enabled ? 'mic' : 'mic_off'}</span>`;
    micBtn.classList.toggle('active', enabled);
});

cameraBtn.addEventListener('click', () => {
    const enabled = myStream.getVideoTracks()[0].enabled;
    myStream.getVideoTracks()[0].enabled = !enabled;
    cameraBtn.innerHTML = `<span class="material-icons">${!enabled ? 'videocam' : 'videocam_off'}</span>`;
    cameraBtn.classList.toggle('active', enabled);
});

leaveBtn.addEventListener('click', () => {
    if (confirm('Leave meeting?')) {
        myPeer.destroy();
        window.location.href = 'index.html';
    }
});
