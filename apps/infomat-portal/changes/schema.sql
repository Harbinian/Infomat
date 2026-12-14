-- Provision once as an administrator in a dedicated, empty MySQL 8.4 database.
-- The account must already exist with a unique credential and no roles or other grants.
CREATE DATABASE change_control CHARACTER SET utf8mb4 COLLATE utf8mb4_bin;
USE change_control;

CREATE TABLE tickets (
  id CHAR(36) PRIMARY KEY, trace_id CHAR(36) NOT NULL,
  parent_ticket_id CHAR(36), version INT UNSIGNED NOT NULL, state VARCHAR(32) NOT NULL,
  applicant VARCHAR(100) NOT NULL, department VARCHAR(100) NOT NULL, business_line VARCHAR(100) NOT NULL,
  owners JSON NOT NULL, table_id VARCHAR(128) NOT NULL, reason VARCHAR(64) NOT NULL,
  created_ms BIGINT NOT NULL, next_ms BIGINT, sealed MEDIUMBLOB NOT NULL,
  FOREIGN KEY (parent_ticket_id) REFERENCES tickets(id),
  INDEX (state, created_ms, id), INDEX (table_id, created_ms, id), INDEX (reason, created_ms, id),
  INDEX (applicant, created_ms, id), INDEX (department, created_ms, id), INDEX (business_line, created_ms, id),
  INDEX (created_ms, id), INDEX (next_ms), UNIQUE (trace_id)
);
CREATE TABLE audit_events (
  seq BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ticket_id CHAR(36) NOT NULL, trace_id CHAR(36) NOT NULL,
  kind ENUM('TICKET_SNAPSHOT','TRANSITION_EVENT','DATA_DIFF','EXECUTION_RECEIPT') NOT NULL,
  created_ms BIGINT NOT NULL, operator_id VARCHAR(100) NOT NULL,
  detail JSON NOT NULL, INDEX (ticket_id,seq), INDEX (trace_id,seq),
  FOREIGN KEY (ticket_id) REFERENCES tickets(id)
);
CREATE TABLE evidence_objects (
  uploader VARCHAR(100) NOT NULL, file_hash CHAR(64) NOT NULL, sealed MEDIUMBLOB NOT NULL,
  PRIMARY KEY (uploader,file_hash)
);

-- Only mutable workflow state can be replaced. No schema, global, role or DELETE grants.
GRANT SELECT, INSERT, UPDATE ON change_control.tickets TO 'change_app'@'%';
GRANT SELECT, INSERT ON change_control.audit_events TO 'change_app'@'%';
GRANT SELECT, INSERT ON change_control.evidence_objects TO 'change_app'@'%';
