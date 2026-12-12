// Approved rules, initial serials and ERP registration duties are supplied separately.
// Creating the storage must never issue a code, change an account or publish a version.
const options = 'ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin';
const statements = [
  `CREATE TABLE IF NOT EXISTS enterprise_employee_sync (
    singleton TINYINT PRIMARY KEY, source_cursor VARCHAR(128) CHARACTER SET ascii NOT NULL,
    synced_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
  ) ${options}`,
  `CREATE TABLE IF NOT EXISTS enterprise_employee_current (
    person_id BIGINT PRIMARY KEY, values_json JSON NOT NULL
  ) ${options}`,
  `CREATE TABLE IF NOT EXISTS enterprise_edition_locks (
    lock_name VARCHAR(32) PRIMARY KEY
  ) ${options}`,
  `CREATE TABLE IF NOT EXISTS enterprise_editions (
    id CHAR(36) CHARACTER SET ascii PRIMARY KEY,
    category_key VARCHAR(64) NOT NULL, object_key VARCHAR(128) NOT NULL,
    version_no INT UNSIGNED NOT NULL, title VARCHAR(255) NOT NULL,
    row_count INT UNSIGNED NOT NULL, content_hash CHAR(64) CHARACTER SET ascii NOT NULL,
    content_json JSON NOT NULL, source_ref VARCHAR(255) NOT NULL,
    actor_account_id BIGINT NULL, actor_person_id BIGINT NULL, change_reason TEXT NULL,
    published_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    UNIQUE KEY ux_edition_version (category_key, object_key, version_no),
    INDEX ix_edition_list (category_key, published_at)
  ) ${options}`,
  `CREATE TABLE IF NOT EXISTS enterprise_inventory_rules (
    rule_ref VARCHAR(128) PRIMARY KEY, category_name VARCHAR(128) NOT NULL,
    basis VARCHAR(255) NOT NULL, baseline_basis VARCHAR(255) NOT NULL,
    effective_from DATETIME NOT NULL, effective_until DATETIME NULL,
    code_prefix VARCHAR(96) NOT NULL, code_suffix VARCHAR(32) NOT NULL,
    serial_width TINYINT UNSIGNED NOT NULL, first_serial DECIMAL(30,0) UNSIGNED NOT NULL,
    next_serial DECIMAL(31,0) UNSIGNED NOT NULL,
    last_serial DECIMAL(30,0) UNSIGNED NOT NULL, identity_fields JSON NOT NULL,
    actor_account_id BIGINT NOT NULL, actor_person_id BIGINT NOT NULL,
    INDEX ix_inventory_rule_class (category_name, effective_from)
  ) ${options}`,
  `CREATE TABLE IF NOT EXISTS enterprise_inventory (
    code VARCHAR(128) PRIMARY KEY, name VARCHAR(255) NOT NULL, category_name VARCHAR(128) NOT NULL,
    specification VARCHAR(255) NOT NULL, unit VARCHAR(64) NOT NULL, identity_values JSON NOT NULL,
    aliases_json JSON NOT NULL, replaces_code VARCHAR(128) NULL,
    status VARCHAR(16) NOT NULL, version_no INT UNSIGNED NOT NULL, rule_ref VARCHAR(128) NOT NULL,
    INDEX ix_inventory_name (name),
    CONSTRAINT fk_enterprise_inventory_rule FOREIGN KEY (rule_ref) REFERENCES enterprise_inventory_rules(rule_ref),
    CONSTRAINT fk_enterprise_inventory_original FOREIGN KEY (replaces_code) REFERENCES enterprise_inventory(code)
  ) ${options}`,
  `CREATE TABLE IF NOT EXISTS enterprise_inventory_requests (
    request_id CHAR(36) CHARACTER SET ascii PRIMARY KEY, request_hash CHAR(64) CHARACTER SET ascii NOT NULL,
    actor_person_id BIGINT NOT NULL, actor_account_id BIGINT NOT NULL,
    edition_id CHAR(36) CHARACTER SET ascii NOT NULL,
    CONSTRAINT fk_inventory_request_edition FOREIGN KEY (edition_id) REFERENCES enterprise_editions(id)
  ) ${options}`,
  `CREATE TABLE IF NOT EXISTS enterprise_inventory_erp (
    account_set VARCHAR(128) NOT NULL, inventory_code VARCHAR(128) NOT NULL, erp_code VARCHAR(128) NOT NULL,
    basis VARCHAR(255) NOT NULL, actor_person_id BIGINT NOT NULL, actor_account_id BIGINT NOT NULL,
    recorded_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    PRIMARY KEY (account_set, inventory_code), UNIQUE KEY ux_account_erp (account_set, erp_code),
    CONSTRAINT fk_enterprise_erp_inventory FOREIGN KEY (inventory_code) REFERENCES enterprise_inventory(code)
  ) ${options}`,
  `CREATE TABLE IF NOT EXISTS enterprise_file_categories (
    object_id CHAR(36) CHARACTER SET ascii PRIMARY KEY, key_header VARCHAR(128) NOT NULL,
    source_basis VARCHAR(255) NOT NULL, publisher_person_ids JSON NOT NULL, enabled TINYINT(1) NOT NULL,
    CONSTRAINT fk_file_category_object FOREIGN KEY (object_id) REFERENCES enterprise_registry(record_id)
  ) ${options}`,
  `CREATE TABLE IF NOT EXISTS enterprise_file_category_history (
    event_id BIGINT AUTO_INCREMENT PRIMARY KEY, object_id CHAR(36) CHARACTER SET ascii NOT NULL,
    before_json JSON NULL, after_json JSON NOT NULL, change_basis VARCHAR(255) NOT NULL, database_actor VARCHAR(288) NOT NULL,
    recorded_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    INDEX ix_file_config_history (object_id,event_id),
    CONSTRAINT fk_file_history_object FOREIGN KEY (object_id) REFERENCES enterprise_file_categories(object_id)
  ) ${options}`,
  `CREATE TABLE IF NOT EXISTS enterprise_file_requests (
    request_id CHAR(36) CHARACTER SET ascii PRIMARY KEY, request_hash CHAR(64) CHARACTER SET ascii NOT NULL,
    actor_person_id BIGINT NOT NULL, actor_account_id BIGINT NOT NULL,
    edition_id CHAR(36) CHARACTER SET ascii NOT NULL,
    CONSTRAINT fk_file_request_edition FOREIGN KEY (edition_id) REFERENCES enterprise_editions(id)
  ) ${options}`
];
module.exports = { statements };
