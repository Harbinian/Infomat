function directorySplitEnabled(env = process.env) {
  return env.DIRECTORY_SPLIT_ISOLATED === '1' || env.DIRECTORY_SPLIT_FORMAL === '1';
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function formalDirectoryConfig(env = process.env) {
  if (env.DIRECTORY_SPLIT_FORMAL !== '1') return null;
  const { DIRECTORY_SPLIT_ISOLATED, DIRECTORY_DEPLOYMENT_ID, DIRECTORY_MYSQL_SERVER_UUID,
    DIRECTORY_MDM_DATABASE, DIRECTORY_MYSQL_DATABASE } = env;
  if (DIRECTORY_SPLIT_ISOLATED === '1' || !uuid.test(DIRECTORY_DEPLOYMENT_ID || '') ||
      !uuid.test(DIRECTORY_MYSQL_SERVER_UUID || '') || !/^[a-z][a-z0-9_]{0,63}$/.test(DIRECTORY_MDM_DATABASE || '') ||
      !/^[a-z][a-z0-9_]{0,63}$/.test(DIRECTORY_MYSQL_DATABASE || '') || DIRECTORY_MDM_DATABASE === DIRECTORY_MYSQL_DATABASE) {
    throw new Error('DIRECTORY_FORMAL_CONFIG_INVALID');
  }
  return { deploymentId:DIRECTORY_DEPLOYMENT_ID, serverUuid:DIRECTORY_MYSQL_SERVER_UUID,
    mdmDatabase:DIRECTORY_MDM_DATABASE, directoryDatabase:DIRECTORY_MYSQL_DATABASE };
}

async function verifyFormalDirectoryDatabase(db, config, expectedDatabase) {
  const [[row]] = await db.execute('SELECT DATABASE() AS db, @@server_uuid AS server_uuid, deployment_id FROM directory_authority_lock WHERE singleton=1');
  if (row?.db !== expectedDatabase || row.server_uuid !== config.serverUuid || row.deployment_id !== config.deploymentId) {
    throw new Error('DIRECTORY_FORMAL_TARGET_MISMATCH');
  }
}

function assertIsolatedDirectoryTarget(env = process.env) {
  const port = Number(env.MYSQL_PORT);
  if (env.MYSQL_HOST !== '127.0.0.1' || !/^stage\d{2}_isolated_[a-f0-9]{32}$/.test(env.MYSQL_DATABASE || '') ||
      !Number.isInteger(port) || port < 1 || port > 65535 || [3306, 3307].includes(port)) {
    throw new Error('DIRECTORY_SPLIT_REQUIRES_ISOLATED_MYSQL');
  }
}

async function lockDirectoryAuthority(db, config = formalDirectoryConfig(), expectedDatabase = config?.mdmDatabase) {
  const [rows] = config
    ? await db.execute('SELECT singleton FROM directory_authority_lock WHERE singleton=1 AND deployment_id=? AND @@server_uuid=? AND DATABASE()=? FOR UPDATE',
      [config.deploymentId,config.serverUuid,expectedDatabase])
    : await db.execute('SELECT singleton FROM directory_authority_lock WHERE singleton=1 FOR UPDATE');
  if (rows.length !== 1) throw new Error('DIRECTORY_AUTHORITY_LOCK_UNAVAILABLE');
}

function personAuthorityReadLock() {
  return directorySplitEnabled() ? 'FOR SHARE' : 'FOR UPDATE';
}

module.exports = { directorySplitEnabled, assertIsolatedDirectoryTarget, formalDirectoryConfig,
  verifyFormalDirectoryDatabase, lockDirectoryAuthority, personAuthorityReadLock };
