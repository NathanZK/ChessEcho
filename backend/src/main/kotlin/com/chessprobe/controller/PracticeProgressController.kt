package com.chessprobe.controller

import com.chessprobe.dto.ClusterProgressResponse
import com.chessprobe.dto.ClusterProgressRow
import com.chessprobe.dto.PracticedPositionsResponse
import com.chessprobe.service.AccountSelectionRequiredException
import com.chessprobe.service.PracticedPositionProgressService
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.weakness.ClusterProgressService
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestMapping
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import java.util.UUID

/**
 * The Progress tab's reads. All require a session (401 for guests) and a connected `accountId`: 400
 * `ACCOUNT_SELECTION_REQUIRED` when missing, 404 when unknown or not connected.
 */
@RestController
@RequestMapping("/api/progress")
class PracticeProgressController(
    private val positionProgressService: PracticedPositionProgressService,
    private val clusterProgressService: ClusterProgressService,
) {
    /** Practised exact positions, paged; 400 for a negative [page] or a [size] outside 1..100. */
    @GetMapping("/positions")
    fun positions(
        @RequestParam(required = false) accountId: UUID?,
        @RequestParam(defaultValue = "0") page: Int,
        @RequestParam(defaultValue = "50") size: Int,
        principal: AuthenticatedPrincipal,
    ): PracticedPositionsResponse = positionProgressService.list(selected(accountId), principal, page, size)

    /** Practised cluster weaknesses of the active snapshots. */
    @GetMapping("/weaknesses")
    fun weaknesses(
        @RequestParam(required = false) accountId: UUID?,
        principal: AuthenticatedPrincipal,
    ): List<ClusterProgressRow> = clusterProgressService.list(selected(accountId), principal)

    /** One cluster's baseline and intervals; 404 when it is not in the account's active snapshots. */
    @GetMapping("/weaknesses/{clusterId}")
    fun weakness(
        @PathVariable clusterId: UUID,
        @RequestParam(required = false) accountId: UUID?,
        principal: AuthenticatedPrincipal,
    ): ClusterProgressResponse = clusterProgressService.detail(clusterId, selected(accountId), principal)

    private fun selected(accountId: UUID?): UUID = accountId ?: throw AccountSelectionRequiredException()
}
