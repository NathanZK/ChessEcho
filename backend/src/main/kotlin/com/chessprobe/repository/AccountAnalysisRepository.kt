package com.chessprobe.repository

import com.chessprobe.domain.AccountAnalysis
import org.springframework.data.jpa.repository.JpaRepository
import java.util.UUID

/** Persistence for [AccountAnalysis] rows, keyed by chess account id. */
interface AccountAnalysisRepository : JpaRepository<AccountAnalysis, UUID>
