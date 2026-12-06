package com.chessprobe.config

/**
 * Database products (as reported by JDBC metadata) whose `INSERT ... ON CONFLICT` accepts a conflict target,
 * including one over an expression index. PostgreSQL serves the web application and SQLite the desktop build;
 * H2, used by some tests in PostgreSQL mode, does not qualify and takes the fallback paths.
 */
val CONFLICT_SAFE_DATABASES: Set<String> = setOf("PostgreSQL", "SQLite")
