const statements = [
  `CREATE TABLE IF NOT EXISTS enterprise_registry (
    record_id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
    record_kind VARCHAR(16) NOT NULL,
    object_id CHAR(36) CHARACTER SET ascii NULL,
    version_key CHAR(64) CHARACTER SET ascii NULL,
    revision INT UNSIGNED NOT NULL,
    payload JSON NOT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    UNIQUE KEY version_key (version_key),
    INDEX ix_enterprise_registry_object (object_id, record_kind),
    CONSTRAINT fk_enterprise_registry_object FOREIGN KEY (object_id) REFERENCES enterprise_registry(record_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS enterprise_registry_history (
    record_id CHAR(36) CHARACTER SET ascii NOT NULL,
    revision INT UNSIGNED NOT NULL,
    actor_kind VARCHAR(24) NOT NULL,
    actor_account_id BIGINT NOT NULL,
    payload JSON NOT NULL,
    changed_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (record_id, revision),
    CONSTRAINT fk_enterprise_registry_history FOREIGN KEY (record_id) REFERENCES enterprise_registry(record_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS enterprise_registry_imports (
    file_digest CHAR(64) CHARACTER SET ascii PRIMARY KEY,
    object_count INT UNSIGNED NOT NULL
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
];

module.exports = { statements };
