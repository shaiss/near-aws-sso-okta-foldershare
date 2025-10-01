// Configuration is provided by config.json during deployment. Defaults support local testing.
const defaultConfig = {
    region: 'us-east-1',
    userPoolId: '',
    userPoolClientId: '',
    identityPoolId: '',
    dataBucketName: '',
    cognitoDomain: '',
    cloudfrontDomainName: ''
};

let config = { ...defaultConfig };
let isConfigReady = false;

const REQUIRED_CONFIG_KEYS = [
    'region',
    'userPoolId',
    'userPoolClientId',
    'identityPoolId',
    'dataBucketName',
    'cognitoDomain',
    'cloudfrontDomainName'
];

function evaluateConfigReadiness(candidateConfig) {
    return REQUIRED_CONFIG_KEYS.every((key) => {
        const value = candidateConfig?.[key];
        return typeof value === 'string' && value.trim().length > 0;
    });
}

async function loadAppConfig() {
    const isLocalhost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
    const candidateUrls = isLocalhost ? ['/config.local.json', '/config.json'] : ['/config.json'];

    for (const url of candidateUrls) {
        try {
            const response = await fetch(url, { cache: 'no-store' });
            if (!response.ok) {
                continue;
            }

            const loadedConfig = await response.json();
            const mergedConfig = { ...defaultConfig, ...loadedConfig };

            if (evaluateConfigReadiness(mergedConfig)) {
                console.info(`Loaded application configuration from ${url}`);
                return { mergedConfig, ready: true };
            }

            console.warn(`Configuration from ${url} is missing required fields.`);
            return { mergedConfig, ready: false };
        } catch (error) {
            console.warn(`Unable to load configuration from ${url}:`, error);
        }
    }

    return { mergedConfig: { ...defaultConfig }, ready: false };
}

function showConfigurationWarning(message) {
    const loginCard = document.querySelector('#loginSection .card-body');
    const loginButton = document.getElementById('loginButton');

    if (loginButton) {
        loginButton.disabled = true;
    }

    if (!loginCard) {
        alert(message);
        return;
    }

    let warningBanner = document.getElementById('configWarning');

    if (!warningBanner) {
        warningBanner = document.createElement('div');
        warningBanner.id = 'configWarning';
        warningBanner.className = 'alert alert-warning mt-3';
        loginCard.appendChild(warningBanner);
    }

    warningBanner.textContent = message;
}

function ensureConfigurationReady(actionDescription) {
    if (isConfigReady) {
        return true;
    }

    const message = actionDescription
        ? `Application configuration is missing. Unable to ${actionDescription} until config.json is deployed.`
        : 'Application configuration is missing. Please deploy config.json via CDK.';

    showConfigurationWarning(message);
    return false;
}

function validateConfigBeforeAction(actionDescription) {
    if (isConfigReady) {
        return true;
    }

    if (evaluateConfigReadiness(config)) {
        isConfigReady = true;
        return true;
    }

    return ensureConfigurationReady(actionDescription);
}

// Auth module
const auth = {
    currentUser: null,
    
    init() {
        // Check for authorization code in URL (OAuth callback)
        const urlParams = new URLSearchParams(window.location.search);
        const code = urlParams.get('code');

        if (!validateConfigBeforeAction('initialize authentication')) {
            if (code) {
                console.warn('Dropping OAuth callback due to incomplete configuration.');
            }
            return;
        }

        if (code) {
            this.handleAuthCallback(code);
        } else {
            // Check if user is already logged in
            this.checkSession();
        }
    },
    
    async handleAuthCallback(code) {
        showLoading(true);
        try {
            // Exchange authorization code for tokens
            const tokenEndpoint = `${config.cognitoDomain}/oauth2/token`;
            const response = await fetch(tokenEndpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: new URLSearchParams({
                    grant_type: 'authorization_code',
                    client_id: config.userPoolClientId,
                    code: code,
                    redirect_uri: window.location.origin + '/callback'
                })
            });
            
            if (!response.ok) {
                throw new Error('Failed to exchange authorization code');
            }
            
            const tokens = await response.json();
            this.saveTokens(tokens);
            
            // Get user info
            await this.getUserInfo(tokens.access_token);
            
            // Clean URL
            window.history.replaceState({}, document.title, window.location.pathname);
            
            // Show main app
            this.showApp();
        } catch (error) {
            console.error('Auth callback error:', error);
            alert('Authentication failed. Please try again.');
            this.signOut();
        } finally {
            showLoading(false);
        }
    },
    
    saveTokens(tokens) {
        sessionStorage.setItem('idToken', tokens.id_token);
        sessionStorage.setItem('accessToken', tokens.access_token);
        sessionStorage.setItem('refreshToken', tokens.refresh_token);
    },
    
    async getUserInfo(accessToken) {
        const userInfoEndpoint = `${config.cognitoDomain}/oauth2/userInfo`;
        const response = await fetch(userInfoEndpoint, {
            headers: {
                'Authorization': `Bearer ${accessToken}`
            }
        });
        
        if (!response.ok) {
            throw new Error('Failed to get user info');
        }
        
        this.currentUser = await response.json();
        document.getElementById('userEmail').textContent = this.currentUser.email || this.currentUser.preferred_username;
    },
    
    async checkSession() {
        const idToken = sessionStorage.getItem('idToken');
        const accessToken = sessionStorage.getItem('accessToken');
        
        if (idToken && accessToken) {
            try {
                // Verify token is still valid by getting user info
                await this.getUserInfo(accessToken);
                this.showApp();
            } catch (error) {
                console.error('Session invalid:', error);
                this.signOut();
            }
        }
    },
    
    signIn() {
        if (!validateConfigBeforeAction('sign in')) {
            return;
        }

        const authEndpoint = `${config.cognitoDomain}/oauth2/authorize`;
        const params = new URLSearchParams({
            response_type: 'code',
            client_id: config.userPoolClientId,
            redirect_uri: window.location.origin + '/callback',
            scope: 'openid email profile',
            // No identity provider specified - using native Cognito
        });
        
        window.location.href = `${authEndpoint}?${params}`;
    },
    
    signOut() {
        sessionStorage.clear();
        this.currentUser = null;
        
        if (!validateConfigBeforeAction('sign out')) {
            showConfigurationWarning('Unable to log out because the application configuration is missing. Please reload the page after deployment.');
            return;
        }

        // Redirect to Cognito logout
        const logoutEndpoint = `${config.cognitoDomain}/logout`;
        const params = new URLSearchParams({
            client_id: config.userPoolClientId,
            logout_uri: window.location.origin
        });
        
        window.location.href = `${logoutEndpoint}?${params}`;
    },
    
    async showApp() {
        document.getElementById('loginSection').style.display = 'none';
        document.getElementById('appSection').style.display = 'block';
        document.getElementById('userInfo').style.display = 'block';
        
        // Configure AWS credentials
        await this.configureAWSCredentials();
        
        // Initialize S3 operations
        s3Operations.init();
    },
    
    async configureAWSCredentials() {
        const idToken = sessionStorage.getItem('idToken');
        
        if (!validateConfigBeforeAction('configure AWS credentials')) {
            throw new Error('Application configuration is missing. Credentials cannot be configured.');
        }

        AWS.config.credentials = new AWS.CognitoIdentityCredentials({
            IdentityPoolId: config.identityPoolId,
            Logins: {
                [`cognito-idp.${config.region}.amazonaws.com/${config.userPoolId}`]: idToken
            }
        });
        
        await AWS.config.credentials.getPromise();
    }
};

// S3 Operations module
const s3Operations = {
    s3: null,
    uploadAsPublic: false,
    auditPrefix: 'audit/',
    allFiles: [],
    filteredFiles: [],
    currentSort: { field: 'name', direction: 'asc' },
    currentVisibilityFilter: 'all',
    searchQuery: '',
    
    init() {
        if (!validateConfigBeforeAction('initialize S3 operations')) {
            throw new Error('S3 configuration missing. Cannot initialize operations.');
        }

        this.s3 = new AWS.S3({
            apiVersion: '2006-03-01',
            params: { Bucket: config.dataBucketName }
        });
        
        this.listFiles();
        this.setupEventListeners();
    },
    
    isPublicKey(key) {
        return typeof key === 'string' && key.startsWith('files/');
    },

    isPrivateKey(key) {
        return typeof key === 'string' && key.startsWith('private/');
    },

    getPreferredPrefix(key) {
        if (this.isPublicKey(key)) return 'files/';
        if (this.isPrivateKey(key)) return 'private/';
        return '';
    },

    getBaseKey(key) {
        if (typeof key !== 'string') {
            return key;
        }
        if (this.isPublicKey(key)) {
            return key.substring('files/'.length);
        }
        if (this.isPrivateKey(key)) {
            return key.substring('private/'.length);
        }
        const slashIndex = key.indexOf('/');
        return slashIndex > -1 ? key.substring(slashIndex + 1) : key;
    },

    generateVersionStamp() {
        const now = new Date();
        const pad = (value) => value.toString().padStart(2, '0');
        return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}T${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    },

    applyVersionSuffix(baseKey) {
        const segments = (baseKey || '').split('/');
        const fileName = segments.pop() || '';
        const dotIndex = fileName.lastIndexOf('.');
        const baseName = dotIndex !== -1 ? fileName.substring(0, dotIndex) : fileName;
        const extension = dotIndex !== -1 ? fileName.substring(dotIndex) : '';
        const sanitizedBase = baseName.replace(/__\d{8}T\d{6}$/i, '');
        const versionedName = `${sanitizedBase || 'file'}__${this.generateVersionStamp()}${extension}`;
        segments.push(versionedName);
        return segments.filter(Boolean).join('/');
    },

    getAuditKey(key) {
        return `${this.auditPrefix}${key}.json`;
    },

    async fetchAuditLog(key) {
        try {
            const auditObject = await this.s3.getObject({
                Key: this.getAuditKey(key)
            }).promise();
            const body = auditObject.Body.toString('utf-8');
            const events = JSON.parse(body);
            return Array.isArray(events) ? events : [];
        } catch (error) {
            if (error.code === 'NoSuchKey') {
                return [];
            }
            console.error('Fetch audit log error:', error);
            return [];
        }
    },

    async writeAuditLog(key, events) {
        try {
            await this.s3.putObject({
                Key: this.getAuditKey(key),
                Body: JSON.stringify(events, null, 2),
                ContentType: 'application/json',
                ServerSideEncryption: 'AES256'
            }).promise();
        } catch (error) {
            console.error('Write audit log error:', error);
        }
    },

    async recordAuditEvent(key, action, details = {}) {
        if (!key) {
            return;
        }

        const events = await this.fetchAuditLog(key);
        events.push({
            action,
            actor: auth.currentUser?.email || auth.currentUser?.preferred_username || 'unknown',
            timestamp: new Date().toISOString(),
            ...details
        });

        await this.writeAuditLog(key, events);
    },

    async moveAuditLog(oldKey, newKey) {
        if (oldKey === newKey) {
            return;
        }

        const events = await this.fetchAuditLog(oldKey);
        const enrichedEvents = await Promise.all(events.map(async (event) => {
            if (event.action === 'rename' && event.to === newKey) {
                return event;
            }
            return event;
        }));

        if (newKey) {
            await this.writeAuditLog(newKey, enrichedEvents);
        }

        if (oldKey && this.getAuditKey(oldKey) !== this.getAuditKey(newKey)) {
            await this.deleteAuditLog(oldKey);
        }
    },

    async deleteAuditLog(key) {
        try {
            await this.s3.deleteObject({
                Key: this.getAuditKey(key)
            }).promise();
        } catch (error) {
            if (error.code !== 'NoSuchKey') {
                console.error('Delete audit log error:', error);
            }
        }
    },

    encodeKeyForUrl(key) {
        return key.split('/').map(segment => encodeURIComponent(segment)).join('/');
    },

    triggerDownload(url, key) {
        const fileName = key.split('/').pop();
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
    },

    formatKeyForDisplay(key) {
        return key.includes('/') ? key.split('/').pop() : key;
    },

    getEscapedKeyForHandler(key) {
        return JSON.stringify(key);
    },

    setupEventListeners() {
        const dropZone = document.getElementById('dropZone');
        const fileInput = document.getElementById('fileInput');
        const publicToggle = document.getElementById('publicUploadToggle');
        const searchInput = document.getElementById('fileSearchInput');
        const visibilityMenu = document.querySelectorAll('#filterVisibilityDropdown + .dropdown-menu .dropdown-item');
        const sortButtons = document.querySelectorAll('[data-sort]');
        
        // Click to browse
        dropZone.addEventListener('click', () => fileInput.click());
        
        // File selection
        fileInput.addEventListener('change', (e) => {
            this.handleFiles(e.target.files);
        });
        
        // Drag and drop
        dropZone.addEventListener('dragover', (e) => {
            e.preventDefault();
            dropZone.classList.add('drag-over');
        });
        
        dropZone.addEventListener('dragleave', () => {
            dropZone.classList.remove('drag-over');
        });
        
        dropZone.addEventListener('drop', (e) => {
            e.preventDefault();
            dropZone.classList.remove('drag-over');
            this.handleFiles(e.dataTransfer.files);
        });
        
        // Refresh button
        document.getElementById('refreshButton').addEventListener('click', () => {
            this.listFiles();
        });

        if (publicToggle) {
            publicToggle.addEventListener('change', (event) => {
                this.uploadAsPublic = event.target.checked;
                this.updateUploadVisibilityStatus();
            });
            this.uploadAsPublic = false;
            this.updateUploadVisibilityStatus();
        }

        if (searchInput) {
            searchInput.addEventListener('input', (event) => {
                this.searchQuery = event.target.value.trim().toLowerCase();
                this.applyFiltersAndSort();
            });
        }

        if (visibilityMenu?.length) {
            visibilityMenu.forEach((item) => {
                item.addEventListener('click', (event) => {
                    event.preventDefault();
                    visibilityMenu.forEach((el) => el.classList.remove('active'));
                    item.classList.add('active');
                    this.currentVisibilityFilter = item.getAttribute('data-visibility') || 'all';
                    this.applyFiltersAndSort();
                });
            });
        }

        if (sortButtons?.length) {
            sortButtons.forEach((button) => {
                button.addEventListener('click', () => {
                    const field = button.getAttribute('data-sort');
                    if (!field) {
                        return;
                    }

                    if (this.currentSort.field === field) {
                        this.currentSort.direction = this.currentSort.direction === 'asc' ? 'desc' : 'asc';
                    } else {
                        this.currentSort.field = field;
                        this.currentSort.direction = 'asc';
                    }

                    sortButtons.forEach((btn) => btn.classList.remove('active'));
                    button.classList.add('active');

                    this.applyFiltersAndSort();
                });
            });
        }
    },

    updateUploadVisibilityStatus() {
        const statusElement = document.getElementById('uploadVisibilityStatus');
        if (!statusElement) {
            return;
        }

        if (this.uploadAsPublic) {
            statusElement.textContent = 'Public — uploads go to the public files/ folder and are immediately shareable.';
        } else {
            statusElement.textContent = 'Private — uploads stay in the private folder unless you share them later.';
        }
    },
    
    async handleFiles(files) {
        const maxSize = 100 * 1024 * 1024; // 100MB
        
        for (const file of files) {
            if (file.size > maxSize) {
                alert(`File "${file.name}" exceeds 100MB limit`);
                continue;
            }

            await this.uploadFile(file, this.uploadAsPublic);
        }
        
        this.listFiles();
    },
    
    async uploadFile(file, usePublicPrefix = true) {
        const uploadProgress = document.getElementById('uploadProgress');
        const progressBar = document.getElementById('progressBar');
        const uploadStatus = document.getElementById('uploadStatus');

        uploadProgress.style.display = 'block';
        uploadStatus.textContent = `Uploading ${file.name}...`;

        // Refresh AWS credentials before uploading
        await AWS.config.credentials.refreshPromise();

        const params = {
            Key: usePublicPrefix
                ? `files/${this.applyVersionSuffix(file.name)}`
                : `private/${file.name}`,
            Body: file,
            ContentType: file.type || 'application/octet-stream',
            ServerSideEncryption: 'AES256',
            Metadata: {
                'uploaded-by': auth.currentUser.email || auth.currentUser.preferred_username,
                'upload-time': new Date().toISOString()
            }
        };

        try {
            await this.s3.upload(params)
                .on('httpUploadProgress', (progress) => {
                    const percentage = Math.round((progress.loaded / progress.total) * 100);
                    progressBar.style.width = percentage + '%';
                    progressBar.textContent = percentage + '%';
                })
                .promise();
                
            uploadStatus.textContent = `Successfully uploaded ${file.name}`;
            setTimeout(() => {
                uploadProgress.style.display = 'none';
                progressBar.style.width = '0%';
            }, 2000);

            await this.recordAuditEvent(params.Key, usePublicPrefix ? 'upload_public' : 'upload_private', {
                originalName: file.name
            });
        } catch (error) {
            console.error('Upload error:', error);
            alert(`Failed to upload ${file.name}: ${error.message}`);
            uploadProgress.style.display = 'none';
        }
    },
    
    async listFiles() {
        showLoading(true);

        try {
            // Refresh AWS credentials before making requests
            await AWS.config.credentials.refreshPromise();

            const data = await this.s3.listObjectsV2().promise();
            this.allFiles = (data.Contents || []).sort((a, b) => new Date(b.LastModified) - new Date(a.LastModified));
            await this.loadMetadataForFiles();
            this.applyFiltersAndSort();
        } catch (error) {
            console.error('List files error:', error);
            const fileList = document.getElementById('fileList');
            if (fileList) {
                fileList.innerHTML = '<div class="alert alert-danger">Failed to load files</div>';
            }
        } finally {
            showLoading(false);
        }
    },

    applyFiltersAndSort() {
        const fileList = document.getElementById('fileList');
        if (!fileList) {
            return;
        }

        const filtered = this.allFiles
            .filter(item => !item.Key.startsWith(this.auditPrefix))
            .filter((item) => {
            const keyLower = item.Key.toLowerCase();
            const matchesQuery = this.searchQuery ? keyLower.includes(this.searchQuery) : true;
            const isPublic = this.isPublicKey(item.Key);

            let matchesVisibility = true;
            if (this.currentVisibilityFilter === 'public') {
                matchesVisibility = isPublic;
            } else if (this.currentVisibilityFilter === 'private') {
                matchesVisibility = !isPublic;
            }

            return matchesQuery && matchesVisibility;
        });

        const sorted = filtered.sort((a, b) => {
            switch (this.currentSort.field) {
                case 'size':
                    return this.currentSort.direction === 'asc' ? a.Size - b.Size : b.Size - a.Size;
                case 'modified':
                    return this.currentSort.direction === 'asc'
                        ? new Date(a.LastModified) - new Date(b.LastModified)
                        : new Date(b.LastModified) - new Date(a.LastModified);
                case 'name':
                default:
                    return this.currentSort.direction === 'asc'
                        ? a.Key.localeCompare(b.Key)
                        : b.Key.localeCompare(a.Key);
            }
        });

        this.filteredFiles = sorted;

        if (!sorted.length) {
            fileList.innerHTML = `
                <div class="text-center text-muted">
                    <i class="bi bi-inbox" style="font-size: 3rem;"></i>
                    <p>No files match your filters</p>
                </div>
            `;
        } else {
            fileList.innerHTML = sorted.map(item => this.createFileItem(item)).join('');
        }
    },

    async loadMetadataForFiles() {
        const metadataFetches = this.allFiles
            .filter(item => !item.Key.startsWith(this.auditPrefix))
            .map(async (item) => {
                try {
                    const head = await this.s3.headObject({
                        Key: item.Key
                    }).promise();

                    item.Metadata = {
                        uploadedBy: head.Metadata?.['uploaded-by'] || head.Metadata?.uploadedBy,
                        uploadTime: head.Metadata?.['upload-time'] || head.Metadata?.uploadTime
                    };
                } catch (error) {
                    console.error('HeadObject metadata fetch error:', error);
                }
            });

        await Promise.all(metadataFetches);
    },
    
    createFileItem(item) {
        const fileName = item.Key;
        const fileSize = this.formatFileSize(item.Size);
        const lastModified = new Date(item.LastModified).toLocaleString();
        const displayName = this.formatKeyForDisplay(fileName);
        const escapedKey = this.getEscapedKeyForHandler(fileName);
        const isPublic = this.isPublicKey(fileName);
        const uploader = item.Metadata?.uploadedBy || 'Unknown';
        const uploadTime = item.Metadata?.uploadTime ? new Date(item.Metadata.uploadTime).toLocaleString() : null;
        
        return `
            <div class="file-item">
                <i class="bi bi-file-earmark file-icon"></i>
                <div class="flex-grow-1">
                    <div class="fw-semibold file-name" title="${fileName}">${displayName}</div>
                    <div class="file-meta small">${fileSize} • Modified: ${lastModified}</div>
                    <div class="file-meta small">Uploaded by ${uploader}${uploadTime ? ` • ${uploadTime}` : ''}</div>
                </div>
                <div class="action-buttons">
                    <button class="btn btn-sm btn-outline-primary" onclick='s3Operations.downloadFile(${escapedKey})'>
                        <i class="bi bi-download"></i> Download
                    </button>
                    ${isPublic ? `
                    <button class="btn btn-sm btn-outline-info" onclick='s3Operations.copyCloudFrontUrl(${escapedKey})' title="Copy public URL">
                        <i class="bi bi-link-45deg"></i> URL
                    </button>
                    ` : ''}
                    ${isPublic ? `
                    <button class="btn btn-sm btn-outline-warning" onclick='s3Operations.togglePublicStatus(${escapedKey}, true)' title="Make private">
                        <i class="bi bi-lock"></i> Make Private
                    </button>
                    ` : `
                    <button class="btn btn-sm btn-outline-success" onclick='s3Operations.togglePublicStatus(${escapedKey}, false)' title="Make public">
                        <i class="bi bi-unlock"></i> Make Public
                    </button>
                    `}
                    <button class="btn btn-sm btn-outline-secondary" onclick='s3Operations.renameFile(${escapedKey})'>
                        <i class="bi bi-pencil"></i> Rename
                    </button>
                    <button class="btn btn-sm btn-outline-secondary" onclick='s3Operations.showHistory(${escapedKey})'>
                        <i class="bi bi-clock-history"></i> History
                    </button>
                    <button class="btn btn-sm btn-outline-danger" onclick='s3Operations.deleteFile(${escapedKey})'>
                        <i class="bi bi-trash"></i> Delete
                    </button>
                </div>
            </div>
        `;
    },
    
    formatFileSize(bytes) {
        if (bytes === 0) return '0 Bytes';
        const k = 1024;
        const sizes = ['Bytes', 'KB', 'MB', 'GB'];
        const i = Math.floor(Math.log(bytes) / Math.log(k));
        return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
    },
    
    async downloadFile(key) {
        try {
            await AWS.config.credentials.refreshPromise();

            if (this.isPublicKey(key)) {
                const cloudfrontUrl = this.getCloudFrontUrl(key);
                this.triggerDownload(cloudfrontUrl, key);
            } else {
                const signedUrl = this.s3.getSignedUrl('getObject', {
                    Bucket: config.dataBucketName,
                    Key: key,
                    Expires: 300 // 5 minutes
                });
                this.triggerDownload(signedUrl, key);
            }
        } catch (error) {
            console.error('Download error:', error);
            alert('Failed to download file. Please try again.');
        }
    },

    getCloudFrontUrl(key) {
        const safeKey = this.encodeKeyForUrl(key);
        return `https://${config.cloudfrontDomainName}/${safeKey}`;
    },

    copyCloudFrontUrl(key) {
        if (!this.isPublicKey(key)) {
            alert('This file is not in the public files/ prefix and cannot be shared externally. Rename or move it into the files/ folder to generate a public link.');
            return;
        }

        const url = this.getCloudFrontUrl(key);
        navigator.clipboard.writeText(url).then(() => {
            // Show success feedback
            const notification = document.createElement('div');
            notification.className = 'alert alert-success position-fixed';
            notification.style.cssText = 'top: 20px; right: 20px; z-index: 9999;';
            notification.innerHTML = `<i class="bi bi-check-circle"></i> URL copied to clipboard!`;
            document.body.appendChild(notification);

            setTimeout(() => {
                document.body.removeChild(notification);
            }, 2000);
        }).catch(() => {
            alert('Failed to copy URL to clipboard');
        });
    },
    
    renameFile(oldKey) {
        const modal = new bootstrap.Modal(document.getElementById('renameModal'));
        const newFileNameInput = document.getElementById('newFileName');
        const confirmButton = document.getElementById('confirmRename');
        
        // Pre-fill with current name
        newFileNameInput.value = oldKey;
        
        // Remove old event listener and add new one
        const newConfirmButton = confirmButton.cloneNode(true);
        confirmButton.parentNode.replaceChild(newConfirmButton, confirmButton);
        
        newConfirmButton.addEventListener('click', async () => {
            const newKey = newFileNameInput.value.trim();
            
            if (!newKey || newKey === oldKey) {
                modal.hide();
                return;
            }
            
            modal.hide();
            showLoading(true);

            try {
                // Refresh AWS credentials before renaming
                await AWS.config.credentials.refreshPromise();

                // Copy to new key (maintain files/ prefix if it exists)
                const currentPrefix = s3Operations.getPreferredPrefix(oldKey);
                let targetKey = newKey;

                if (!newKey.includes('/')) {
                    targetKey = currentPrefix ? `${currentPrefix}${newKey}` : newKey;
                } else if (!(newKey.startsWith('files/') || newKey.startsWith('private/'))) {
                    targetKey = newKey.replace(/^\/*/, '');
                }

                let newKeyWithPrefix = targetKey;
                if (newKeyWithPrefix.startsWith('files/')) {
                    const basePortion = newKeyWithPrefix.substring('files/'.length);
                    newKeyWithPrefix = `files/${s3Operations.applyVersionSuffix(basePortion)}`;
                }
                await this.s3.copyObject({
                    CopySource: `${config.dataBucketName}/${oldKey}`,
                    Key: newKeyWithPrefix,
                    ServerSideEncryption: 'AES256',
                    MetadataDirective: 'COPY'
                }).promise();

                // Delete old key
                await this.s3.deleteObject({
                    Key: oldKey
                }).promise();

                await this.moveAuditLog(oldKey, newKeyWithPrefix);
                await this.recordAuditEvent(newKeyWithPrefix, 'rename', {
                    from: oldKey,
                    to: newKeyWithPrefix
                });

                // Refresh list
                this.listFiles();
            } catch (error) {
                console.error('Rename error:', error);
                alert('Failed to rename file');
            } finally {
                showLoading(false);
            }
        });
        
        modal.show();
    },

    async deleteFile(key) {
        const fileName = key.split('/').pop(); // Get just the filename part

        if (!confirm(`Are you sure you want to delete "${fileName}"? This action cannot be undone.`)) {
            return;
        }

        showLoading(true);

        try {
            // Refresh AWS credentials before deleting
            await AWS.config.credentials.refreshPromise();

            await this.s3.deleteObject({
                Key: key
            }).promise();

            await this.deleteAuditLog(key);
            await this.recordAuditEvent(key, 'delete', {
                fileName
            });

            // Refresh the file list
            this.listFiles();

            // Show success message (optional)
            console.log(`Successfully deleted ${fileName}`);
        } catch (error) {
            console.error('Delete error:', error);
            alert(`Failed to delete ${fileName}: ${error.message}`);
        } finally {
            showLoading(false);
        }
    },

    async togglePublicStatus(key, currentlyPublic) {
        showLoading(true);
        try {
            await AWS.config.credentials.refreshPromise();

            const baseKey = this.getBaseKey(key);
            const targetPrefix = currentlyPublic ? 'private/' : 'files/';
            const finalBaseKey = currentlyPublic ? baseKey : this.applyVersionSuffix(baseKey);
            const targetKey = `${targetPrefix}${finalBaseKey}`;

            await this.s3.copyObject({
                CopySource: `${config.dataBucketName}/${key}`,
                Key: targetKey,
                ServerSideEncryption: 'AES256',
                MetadataDirective: 'COPY'
            }).promise();

            await this.s3.deleteObject({
                Key: key
            }).promise();

            await this.moveAuditLog(key, targetKey);
            await this.recordAuditEvent(targetKey, currentlyPublic ? 'make_private' : 'make_public', {
                previousKey: key
            });

            this.listFiles();
        } catch (error) {
            console.error('Toggle public status error:', error);
            alert('Failed to update file visibility. Please try again.');
        } finally {
            showLoading(false);
        }
    },

    async showHistory(key) {
        showLoading(true);
        try {
            await AWS.config.credentials.refreshPromise();
            const events = await this.fetchAuditLog(key);

            const historyContent = document.getElementById('historyContent');
            const historyModalLabel = document.getElementById('historyModalLabel');

            if (!historyContent || !historyModalLabel) {
                return;
            }

            historyModalLabel.textContent = `History • ${key}`;

            if (!events.length) {
                historyContent.innerHTML = `
                    <div class="list-group-item text-muted">
                        No activity recorded yet.
                    </div>
                `;
            } else {
                const sortedEvents = [...events].sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));
                historyContent.innerHTML = sortedEvents.map(event => {
                    const timestamp = new Date(event.timestamp).toLocaleString();
                    const details = Object.entries({ ...event })
                        .filter(([k]) => !['action', 'actor', 'timestamp'].includes(k))
                        .map(([k, v]) => `<span class="badge bg-light text-dark me-1">${k}: ${v}</span>`)
                        .join('');

                    return `
                        <div class="list-group-item">
                            <div class="d-flex justify-content-between align-items-center">
                                <div>
                                    <span class="badge bg-primary-subtle text-primary">${event.action}</span>
                                    <span class="ms-2">${event.actor || 'unknown'}</span>
                                </div>
                                <small class="text-muted">${timestamp}</small>
                            </div>
                            ${details ? `<div class="mt-2">${details}</div>` : ''}
                        </div>
                    `;
                }).join('');
            }

            const modal = new bootstrap.Modal(document.getElementById('historyModal'));
            modal.show();
        } catch (error) {
            console.error('Show history error:', error);
            alert('Failed to load history. Please try again.');
        } finally {
            showLoading(false);
        }
    }
};

// Helper functions
function showLoading(show) {
    document.getElementById('loadingOverlay').style.display = show ? 'flex' : 'none';
}

// Initialize app
document.addEventListener('DOMContentLoaded', () => {
    (async () => {
        const { mergedConfig, ready } = await loadAppConfig();
        config = mergedConfig;
        isConfigReady = ready;

        if (config?.region) {
            AWS.config.region = config.region;
        }

        document.getElementById('loginButton').addEventListener('click', () => {
            auth.signIn();
        });

        auth.init();
    })();
});
