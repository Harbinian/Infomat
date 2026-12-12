// Account status and existing credentials continue to live in user_accounts.
const statements = [
  `CREATE TABLE IF NOT EXISTS enterprise_directory_decisions (
    decision_id BIGINT AUTO_INCREMENT PRIMARY KEY,
    target_account_id BIGINT NOT NULL,
    actor_account_id BIGINT NOT NULL,
    actor_person_id BIGINT NOT NULL,
    access_level ENUM('none','read','maintain') NOT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    INDEX ix_directory_account_decision (target_account_id,decision_id),
    CONSTRAINT fk_directory_decision_target FOREIGN KEY (target_account_id)
      REFERENCES user_accounts(account_id) ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS enterprise_category_grants (
    account_id BIGINT NOT NULL,
    category_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    PRIMARY KEY (account_id, category_key),
    CONSTRAINT fk_enterprise_grant_account FOREIGN KEY (account_id)
      REFERENCES user_accounts(account_id) ON DELETE RESTRICT
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
  `CREATE TABLE IF NOT EXISTS enterprise_account_events (
    event_id BIGINT AUTO_INCREMENT PRIMARY KEY,
    actor_kind VARCHAR(24) NOT NULL,
    actor_account_id BIGINT NOT NULL,
    actor_person_id BIGINT NULL,
    target_person_id BIGINT NOT NULL,
    target_account_id BIGINT NOT NULL,
    action_name VARCHAR(32) NOT NULL,
    category_key VARCHAR(64) CHARACTER SET ascii COLLATE ascii_bin NULL,
    before_status VARCHAR(32) NOT NULL,
    after_status VARCHAR(32) NOT NULL,
    created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
    INDEX ix_enterprise_account_history (target_account_id, event_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`
];

module.exports = { statements };
