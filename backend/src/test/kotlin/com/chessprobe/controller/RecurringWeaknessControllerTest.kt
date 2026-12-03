package com.chessprobe.controller

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.DecisionSeverity
import com.chessprobe.domain.DiscoveryJobStatus
import com.chessprobe.domain.DiscoveryStage
import com.chessprobe.domain.EvaluationLossSeverity
import com.chessprobe.domain.Platform
import com.chessprobe.domain.clustering.ClusterType
import com.chessprobe.dto.ClusterMemberPositionDto
import com.chessprobe.dto.ClusterMemberPositionsResponse
import com.chessprobe.dto.RecurringDiscoveryJobResponse
import com.chessprobe.dto.RecurringDiscoveryRequest
import com.chessprobe.dto.RecurringWeaknessResponse
import com.chessprobe.service.AccountNotFoundException
import com.chessprobe.service.AccountOwnershipService
import com.chessprobe.service.AccountSelectionRequiredException
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.auth.AuthenticatedPrincipal
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.service.weakness.RecurringWeaknessDiscoveryService
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.BeforeEach
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import org.mockito.Mockito.mock
import org.mockito.Mockito.verifyNoInteractions
import org.mockito.Mockito.`when`
import org.mockito.kotlin.any
import org.mockito.kotlin.eq
import org.springframework.http.HttpStatus
import org.springframework.web.server.ResponseStatusException
import java.time.Instant
import java.util.UUID

class RecurringWeaknessControllerTest {
    private val discoveryService = mock(RecurringWeaknessDiscoveryService::class.java)
    private val accountOwnershipService = mock(AccountOwnershipService::class.java)

    private val queryService = org.mockito.Mockito.mock(com.chessprobe.service.weakness.RecurringWeaknessQueryService::class.java)
    private lateinit var controller: RecurringWeaknessController

    private val testAccount =
        ChessAccount(
            id = UUID.randomUUID(),
            platform = "CHESS_COM",
            username = "testplayer",
        )

    @BeforeEach
    fun setup() {
        controller =
            RecurringWeaknessController(
                discoveryService = discoveryService,
                queryService = queryService,
                accountOwnershipService = accountOwnershipService,
            )
    }

    @Test
    fun `POST discover returns 202 Accepted on valid request`() {
        val request = RecurringDiscoveryRequest(username = "testplayer")
        `when`(accountOwnershipService.resolvePrivateRead(Platform.CHESS_COM, "testplayer", null)).thenReturn(testAccount)

        val jobResponse =
            RecurringDiscoveryJobResponse(
                jobId = UUID.randomUUID(),
                accountId = testAccount.id,
                status = DiscoveryJobStatus.QUEUED.name,
                progressPercent = 0,
                stage = DiscoveryStage.INITIALIZING.name,
                errorMessage = null,
                createdAt = Instant.now(),
                updatedAt = Instant.now(),
            )
        `when`(discoveryService.triggerDiscovery(testAccount, request)).thenReturn(jobResponse)

        val response = controller.triggerDiscovery(request, null)
        assertEquals(HttpStatus.ACCEPTED, response.statusCode)
        assertEquals(jobResponse.jobId, response.body?.jobId)
    }

    @Test
    fun `POST discover returns 202 Accepted when authenticated caller provides accountId exclusively`() {
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)
        val request = RecurringDiscoveryRequest(accountId = testAccount.id, username = null)
        `when`(accountOwnershipService.resolvePrivateRead(testAccount.id, principal)).thenReturn(testAccount)

        val jobResponse =
            RecurringDiscoveryJobResponse(
                jobId = UUID.randomUUID(),
                accountId = testAccount.id,
                status = DiscoveryJobStatus.QUEUED.name,
                progressPercent = 0,
                stage = DiscoveryStage.INITIALIZING.name,
                errorMessage = null,
                createdAt = Instant.now(),
                updatedAt = Instant.now(),
            )
        `when`(discoveryService.triggerDiscovery(testAccount, request, principal.appUserId)).thenReturn(jobResponse)

        val response = controller.triggerDiscovery(request, principal)
        assertEquals(HttpStatus.ACCEPTED, response.statusCode)
        assertEquals(jobResponse.jobId, response.body?.jobId)
    }

    @Test
    fun `POST discover throws AccountSelectionRequiredException when authenticated caller provides username`() {
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)
        val request = RecurringDiscoveryRequest(accountId = testAccount.id, username = "testplayer")

        assertThrows<AccountSelectionRequiredException> {
            controller.triggerDiscovery(request, principal)
        }
    }

    @Test
    fun `POST discover throws UnauthenticatedException when unauthenticated caller provides accountId`() {
        val request = RecurringDiscoveryRequest(accountId = testAccount.id, username = null)

        assertThrows<UnauthenticatedException> {
            controller.triggerDiscovery(request, null)
        }
    }

    @Test
    fun `POST discover throws IllegalArgumentException on missing account credentials`() {
        val request = RecurringDiscoveryRequest(accountId = null, username = null)

        assertThrows<IllegalArgumentException> {
            controller.triggerDiscovery(request, null)
        }
    }

    @Test
    fun `GET job status returns the job for its authenticated initiator`() {
        val jobId = UUID.randomUUID()
        val principal = principal()
        `when`(discoveryService.getAuthorizedJob(eq(jobId), eq(principal.appUserId), eq(null), any()))
            .thenReturn(jobResponse(jobId, DiscoveryJobStatus.PROCESSING))

        val response = controller.getJobStatus(jobId, null, principal)
        assertEquals(HttpStatus.OK, response.statusCode)
        assertEquals(DiscoveryJobStatus.PROCESSING.name, response.body?.status)
    }

    @Test
    fun `GET job status returns the job for a guest presenting its access token`() {
        val jobId = UUID.randomUUID()
        `when`(discoveryService.getAuthorizedJob(eq(jobId), eq(null), eq("guest-token"), any()))
            .thenReturn(jobResponse(jobId, DiscoveryJobStatus.PROCESSING))

        val response = controller.getJobStatus(jobId, "guest-token", null)
        assertEquals(HttpStatus.OK, response.statusCode)
    }

    @Test
    fun `GET job status rejects anonymous callers without a token before reading the job`() {
        val jobId = UUID.randomUUID()

        assertThrows<UnauthenticatedException> { controller.getJobStatus(jobId, null, null) }
        assertThrows<UnauthenticatedException> { controller.getJobStatus(jobId, "  ", null) }
        verifyNoInteractions(discoveryService, accountOwnershipService)
    }

    @Test
    fun `GET job status propagates non-initiator rejection`() {
        val jobId = UUID.randomUUID()
        val principal = principal()
        `when`(discoveryService.getAuthorizedJob(eq(jobId), eq(principal.appUserId), eq(null), any()))
            .thenThrow(ForbiddenAccountException("not initiator"))

        assertThrows<ForbiddenAccountException> { controller.getJobStatus(jobId, null, principal) }
    }

    @Test
    fun `GET job status throws NoSuchElementException when job missing`() {
        val jobId = UUID.randomUUID()
        val principal = principal()
        `when`(
            discoveryService.getAuthorizedJob(eq(jobId), eq(principal.appUserId), eq(null), any()),
        ).thenThrow(NoSuchElementException("missing"))

        assertThrows<NoSuchElementException> { controller.getJobStatus(jobId, null, principal) }
    }

    @Test
    fun `POST cancel job cancels for the authenticated initiator`() {
        val jobId = UUID.randomUUID()
        val principal = principal()
        `when`(discoveryService.cancelAuthorizedJob(eq(jobId), eq(principal.appUserId), eq(null), any()))
            .thenReturn(jobResponse(jobId, DiscoveryJobStatus.CANCELLED))

        val response = controller.cancelJob(jobId, null, principal)
        assertEquals(HttpStatus.OK, response.statusCode)
        assertEquals(DiscoveryJobStatus.CANCELLED.name, response.body?.status)
    }

    @Test
    fun `POST cancel job cancels for a guest presenting its access token`() {
        val jobId = UUID.randomUUID()
        `when`(discoveryService.cancelAuthorizedJob(eq(jobId), eq(null), eq("guest-token"), any()))
            .thenReturn(jobResponse(jobId, DiscoveryJobStatus.CANCELLED))

        val response = controller.cancelJob(jobId, "guest-token", null)
        assertEquals(HttpStatus.OK, response.statusCode)
    }

    @Test
    fun `POST cancel job rejects anonymous callers without a token before touching the job`() {
        val jobId = UUID.randomUUID()

        assertThrows<UnauthenticatedException> { controller.cancelJob(jobId, null, null) }
        verifyNoInteractions(discoveryService, accountOwnershipService)
    }

    @Test
    fun `job endpoints pass an account-ownership check that uses the caller's connections`() {
        val jobId = UUID.randomUUID()
        val principal = principal()
        val ownedAccount = UUID.randomUUID()
        `when`(accountOwnershipService.isConnected(principal, ownedAccount)).thenReturn(true)
        val captured = mutableListOf<(UUID) -> Boolean>()
        `when`(discoveryService.cancelAuthorizedJob(eq(jobId), eq(principal.appUserId), eq(null), any())).thenAnswer {
            captured += it.getArgument<(UUID) -> Boolean>(3)
            jobResponse(jobId, DiscoveryJobStatus.CANCELLED)
        }

        controller.cancelJob(jobId, null, principal)

        assertEquals(true, captured.single()(ownedAccount))
        assertEquals(false, captured.single()(UUID.randomUUID()))
    }

    @Test
    fun `POST cancel job propagates non-initiator rejection`() {
        val jobId = UUID.randomUUID()
        val principal = principal()
        `when`(discoveryService.cancelAuthorizedJob(eq(jobId), eq(principal.appUserId), eq(null), any()))
            .thenThrow(ForbiddenAccountException("not initiator"))

        assertThrows<ForbiddenAccountException> { controller.cancelJob(jobId, null, principal) }
    }

    @Test
    fun `GET recurring weaknesses returns 200 OK with weakness list`() {
        `when`(accountOwnershipService.resolvePrivateRead(Platform.CHESS_COM, "testplayer", null)).thenReturn(testAccount)
        val weakness =
            RecurringWeaknessResponse(
                clusterId = UUID.randomUUID(),
                clusterType = ClusterType.STRUCTURAL,
                representativeFen = "fen1",
                memberPositionCount = 12,
                totalOccurrences = 15,
                distinctGamesCount = 3,
                mistakeCount = 5,
                rates = null,
                meanMistakeLoss = null,
                criticality = null,
                timeControlDecisionStats = emptyList(),
                playablePositionCount = 0,
                results = com.chessprobe.dto.ClusterResults(0, 0, 0, null),
                evaluatedOccurrences = 15,
                unevaluatedOccurrences = 0,
                evalLossDistribution = mapOf("BLUNDER" to 2),
                evalLossPercentages = mapOf("BLUNDER" to 13.3),
                formatBreakdown = mapOf("BLITZ" to 15),
            )
        `when`(queryService.getRecurringWeaknesses(testAccount)).thenReturn(listOf(weakness))

        val response = controller.getRecurringWeaknesses(null, "testplayer", null, null)
        assertEquals(HttpStatus.OK, response.statusCode)
        assertEquals(1, response.body?.size)
        assertEquals(weakness.clusterId, response.body?.get(0)?.clusterId)
    }

    @Test
    fun `GET recurring weaknesses returns 200 OK for authenticated caller with accountId exclusively`() {
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)
        `when`(accountOwnershipService.resolvePrivateRead(testAccount.id, principal)).thenReturn(testAccount)
        val weakness =
            RecurringWeaknessResponse(
                clusterId = UUID.randomUUID(),
                clusterType = ClusterType.STRUCTURAL,
                representativeFen = "fen2",
                memberPositionCount = 5,
                totalOccurrences = 8,
                distinctGamesCount = 2,
                mistakeCount = 3,
                rates = null,
                meanMistakeLoss = null,
                criticality = null,
                timeControlDecisionStats = emptyList(),
                playablePositionCount = 0,
                results = com.chessprobe.dto.ClusterResults(0, 0, 0, null),
                evaluatedOccurrences = 8,
                unevaluatedOccurrences = 0,
                evalLossDistribution = mapOf("MISTAKE" to 3),
                evalLossPercentages = mapOf("MISTAKE" to 37.5),
                formatBreakdown = mapOf("RAPID" to 8),
            )
        `when`(queryService.getRecurringWeaknesses(testAccount)).thenReturn(listOf(weakness))

        val response = controller.getRecurringWeaknesses(testAccount.id, null, null, principal)
        assertEquals(HttpStatus.OK, response.statusCode)
        assertEquals(1, response.body?.size)
    }

    @Test
    fun `GET recurring weaknesses with clusterType passes clusterType to discoveryService`() {
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)
        `when`(accountOwnershipService.resolvePrivateRead(testAccount.id, principal)).thenReturn(testAccount)
        val weakness =
            RecurringWeaknessResponse(
                clusterId = UUID.randomUUID(),
                clusterType = ClusterType.STRUCTURAL,
                representativeFen = "fen3",
                memberPositionCount = 5,
                totalOccurrences = 8,
                distinctGamesCount = 2,
                mistakeCount = 3,
                rates = null,
                meanMistakeLoss = null,
                criticality = null,
                timeControlDecisionStats = emptyList(),
                playablePositionCount = 0,
                results = com.chessprobe.dto.ClusterResults(0, 0, 0, null),
                evaluatedOccurrences = 8,
                unevaluatedOccurrences = 0,
                evalLossDistribution = mapOf("MISTAKE" to 3),
                evalLossPercentages = mapOf("MISTAKE" to 37.5),
                formatBreakdown = mapOf("RAPID" to 8),
            )
        `when`(queryService.getRecurringWeaknesses(testAccount, ClusterType.STRUCTURAL)).thenReturn(listOf(weakness))

        val response = controller.getRecurringWeaknesses(testAccount.id, null, ClusterType.STRUCTURAL, principal)
        assertEquals(HttpStatus.OK, response.statusCode)
        assertEquals(1, response.body?.size)
        assertEquals(ClusterType.STRUCTURAL, response.body?.get(0)?.clusterType)
    }

    @Test
    fun `GET recurring weaknesses throws AccountSelectionRequiredException when authenticated caller provides username`() {
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)

        assertThrows<AccountSelectionRequiredException> {
            controller.getRecurringWeaknesses(testAccount.id, "testplayer", null, principal)
        }
    }

    @Test
    fun `GET recurring weaknesses throws UnauthenticatedException when unauthenticated caller provides accountId`() {
        assertThrows<UnauthenticatedException> {
            controller.getRecurringWeaknesses(testAccount.id, null, null, null)
        }
    }

    @Test
    fun `GET cluster positions returns 200 OK with positions for authenticated caller`() {
        val clusterId = UUID.randomUUID()
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)
        val expectedResponse =
            ClusterMemberPositionsResponse(
                page = 0,
                size = 20,
                totalElements = 1L,
                totalPages = 1,
                hasNext = false,
                positions =
                    listOf(
                        ClusterMemberPositionDto(
                            positionId = UUID.randomUUID(),
                            fen = "rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1",
                            playerColor = "BLACK",
                            movePlayed = "e5",
                            targetMove = "c5",
                            evalLoss = 0.5,
                            mistakeSeverity = EvaluationLossSeverity.INACCURACY,
                            decisionTimeMs = 4500L,
                            decisionSeverity = DecisionSeverity.NO_CONCERN,
                            timeControl = "BLITZ",
                            gameId = UUID.randomUUID(),
                            platformGameId = "chesscom_12345",
                            plyNumber = 2,
                            moveNumber = 1,
                        ),
                    ),
            )

        `when`(queryService.getClusterAccountId(clusterId)).thenReturn(testAccount.id)
        `when`(accountOwnershipService.resolvePrivateRead(testAccount.id, principal)).thenReturn(testAccount)
        `when`(queryService.getClusterPositions(clusterId, testAccount, 0, 20, false)).thenReturn(expectedResponse)

        val response = controller.getClusterPositions(clusterId, 0, 20, false, null, principal)
        assertEquals(HttpStatus.OK, response.statusCode)
        val body = response.body
        assertEquals(1L, body?.totalElements)
        assertEquals("e5", body?.positions?.firstOrNull()?.movePlayed)
        assertEquals(EvaluationLossSeverity.INACCURACY, body?.positions?.firstOrNull()?.mistakeSeverity)
    }

    @Test
    fun `GET cluster positions throws UnauthenticatedException when unauthenticated`() {
        val clusterId = UUID.randomUUID()

        assertThrows<UnauthenticatedException> {
            controller.getClusterPositions(clusterId, 0, 20, false, null, null)
        }
    }

    @Test
    fun `GET cluster positions throws ResponseStatusException with 400 when page or size is invalid`() {
        val clusterId = UUID.randomUUID()
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)

        val exNegativePage =
            assertThrows<ResponseStatusException> {
                controller.getClusterPositions(clusterId, -1, 20, false, null, principal)
            }
        assertEquals(HttpStatus.BAD_REQUEST, exNegativePage.statusCode)

        val exZeroSize =
            assertThrows<ResponseStatusException> {
                controller.getClusterPositions(clusterId, 0, 0, false, null, principal)
            }
        assertEquals(HttpStatus.BAD_REQUEST, exZeroSize.statusCode)

        val exOversize =
            assertThrows<ResponseStatusException> {
                controller.getClusterPositions(clusterId, 0, 101, false, null, principal)
            }
        assertEquals(HttpStatus.BAD_REQUEST, exOversize.statusCode)
    }

    @Test
    fun `GET cluster positions throws ResponseStatusException with 404 when cluster not found`() {
        val clusterId = UUID.randomUUID()
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)

        `when`(queryService.getClusterAccountId(clusterId)).thenReturn(null)

        val ex =
            assertThrows<ResponseStatusException> {
                controller.getClusterPositions(clusterId, 0, 20, false, null, principal)
            }
        assertEquals(HttpStatus.NOT_FOUND, ex.statusCode)
    }

    @Test
    fun `GET cluster positions returns 403 for an authenticated non-owner`() {
        val clusterId = UUID.randomUUID()
        val principal = principal()
        `when`(queryService.getClusterAccountId(clusterId)).thenReturn(testAccount.id)
        `when`(accountOwnershipService.resolvePrivateRead(testAccount.id, principal))
            .thenThrow(ForbiddenAccountException("not owner"))

        assertThrows<ForbiddenAccountException> {
            controller.getClusterPositions(clusterId, 0, 20, false, null, principal)
        }
    }

    @Test
    fun `GET cluster positions returns 404 when the requested account does not exist`() {
        val clusterId = UUID.randomUUID()
        val missingAccountId = UUID.randomUUID()
        val principal = principal()
        `when`(accountOwnershipService.resolvePrivateRead(missingAccountId, principal))
            .thenThrow(AccountNotFoundException("missing"))

        val ex =
            assertThrows<ResponseStatusException> {
                controller.getClusterPositions(clusterId, 0, 20, false, missingAccountId, principal)
            }
        assertEquals(HttpStatus.NOT_FOUND, ex.statusCode)
    }

    @Test
    fun `GET cluster positions forwards playableOnly parameter`() {
        val clusterId = UUID.randomUUID()
        val principal = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)
        val expectedResponse =
            ClusterMemberPositionsResponse(
                page = 0,
                size = 100,
                totalElements = 0L,
                totalPages = 0,
                hasNext = false,
                positions = emptyList(),
            )

        `when`(queryService.getClusterAccountId(clusterId)).thenReturn(testAccount.id)
        `when`(accountOwnershipService.resolvePrivateRead(testAccount.id, principal)).thenReturn(testAccount)
        `when`(queryService.getClusterPositions(clusterId, testAccount, 0, 100, true)).thenReturn(expectedResponse)

        val response = controller.getClusterPositions(clusterId, 0, 100, true, null, principal)
        assertEquals(HttpStatus.OK, response.statusCode)
        assertEquals(0L, response.body?.totalElements)
    }

    private fun jobResponse(
        jobId: UUID,
        status: DiscoveryJobStatus,
    ) = RecurringDiscoveryJobResponse(
        jobId = jobId,
        accountId = testAccount.id,
        status = status.name,
        progressPercent = 40,
        stage = DiscoveryStage.CLUSTERING.name,
        errorMessage = null,
        createdAt = Instant.now(),
        updatedAt = Instant.now(),
    )

    private fun principal() = AuthenticatedPrincipal(appUserId = UUID.randomUUID(), devPrincipal = false)
}
