-- Better Auth 1.7.31: email/password, email OTP, two-factor, persistent rate limits.
CREATE TABLE IF NOT EXISTS user(id TEXT PRIMARY KEY NOT NULL,name TEXT NOT NULL,email TEXT UNIQUE NOT NULL,emailVerified INTEGER NOT NULL,image TEXT,createdAt DATE NOT NULL,updatedAt DATE NOT NULL,twoFactorEnabled INTEGER);
CREATE TABLE IF NOT EXISTS session(id TEXT PRIMARY KEY NOT NULL,expiresAt DATE NOT NULL,token TEXT UNIQUE NOT NULL,createdAt DATE NOT NULL,updatedAt DATE NOT NULL,ipAddress TEXT,userAgent TEXT,userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS account(id TEXT PRIMARY KEY NOT NULL,accountId TEXT NOT NULL,providerId TEXT NOT NULL,userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,accessToken TEXT,refreshToken TEXT,idToken TEXT,accessTokenExpiresAt DATE,refreshTokenExpiresAt DATE,scope TEXT,password TEXT,createdAt DATE NOT NULL,updatedAt DATE NOT NULL);
CREATE TABLE IF NOT EXISTS verification(id TEXT PRIMARY KEY NOT NULL,identifier TEXT NOT NULL,value TEXT NOT NULL,expiresAt DATE NOT NULL,createdAt DATE NOT NULL,updatedAt DATE NOT NULL);
CREATE TABLE IF NOT EXISTS twoFactor(id TEXT PRIMARY KEY NOT NULL,secret TEXT NOT NULL,backupCodes TEXT NOT NULL,userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,verified INTEGER,failedVerificationCount INTEGER,lockedUntil DATE);
CREATE TABLE IF NOT EXISTS rateLimit(id TEXT PRIMARY KEY NOT NULL,key TEXT UNIQUE NOT NULL,count INTEGER NOT NULL,lastRequest BIGINT NOT NULL);
CREATE INDEX IF NOT EXISTS session_userId_idx ON session(userId);
CREATE INDEX IF NOT EXISTS account_userId_idx ON account(userId);
CREATE INDEX IF NOT EXISTS verification_identifier_idx ON verification(identifier);
CREATE INDEX IF NOT EXISTS twoFactor_userId_idx ON twoFactor(userId);
CREATE INDEX IF NOT EXISTS twoFactor_secret_idx ON twoFactor(secret);
CREATE TABLE IF NOT EXISTS grants(id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,email TEXT NOT NULL,member TEXT REFERENCES user(id) ON DELETE CASCADE,role TEXT NOT NULL CHECK(role IN ('viewer','editor')),project TEXT,expires INTEGER NOT NULL,UNIQUE(owner,email));
CREATE INDEX IF NOT EXISTS invited ON grants(email);
CREATE TABLE IF NOT EXISTS selections(session TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE,context TEXT NOT NULL,active TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS context_idx ON selections(context);
CREATE TABLE IF NOT EXISTS access_events(event TEXT NOT NULL,actor TEXT NOT NULL,target TEXT,at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS accepted_terms(userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,version TEXT NOT NULL,acceptedAt INTEGER NOT NULL,PRIMARY KEY(userId,version));
