package com.chessprobe.service.weakness

import com.chessprobe.domain.ChessAccount
import com.chessprobe.domain.DiscoveryJobStatus
import com.chessprobe.dto.RecurringDiscoveryRequest
import com.chessprobe.repository.EngineAnalysisRepository
import com.chessprobe.repository.PositionOccurrenceRepository
import com.chessprobe.repository.clustering.PositionClusterAssignmentRepository
import com.chessprobe.repository.clustering.PositionClusterRepository
import com.chessprobe.repository.clustering.PositionClusterSnapshotRepository
import com.chessprobe.service.ForbiddenAccountException
import com.chessprobe.service.auth.UnauthenticatedException
import com.chessprobe.service.clustering.CommunityWeaknessService
import com.chessprobe.service.clustering.PositionClusteringService
import com.chessprobe.service.similarity.SimilarityConcurrencyManager
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertThrows
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.mockito.Mockito.mock
import java.util.UUID

/** Issue #832: discovery job access is initiator-only for authenticated jobs and token-gated for guest jobs. */
class RecurringWeaknessDiscoveryJobAccessTest {
    private val service =
        RecurringWeaknessDiscoveryService(
            occurrenceRepository = mock(PositionOccurrenceRepository::class.java),
            engineAnalysisRepository = mock(EngineAnalysisRepository::class.java),
            snapshotRepository = mock(PositionClusterSnapshotRepository::class.java),
            clusterRepository = mock(PositionClusterRepository::class.java),
            assignmentRepository = mock(PositionClusterAssignmentRepository::class.java),
            communityWeaknessService = mock(CommunityWeaknessService::class.java),
            concurrencyManager = mock(SimilarityConcurrencyManager::class.java),
            clusteringService = mock(PositionClusteringService::class.java),
        )

    private val testAccount = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "grandmaster")

    @Test
    fun `guest-triggered job returns a guest access token once and records no initiator`() {
        val response = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest())

        val token = requireNotNull(response.guestAccessToken) { "guest job must return an access token" }
        assertTrue(token.length >= 40, "token must carry at least 256 bits")
        assertNull(service.getJob(response.jobId)?.guestAccessToken, "token must not be echoed by later reads")
        assertNull(service.getAuthorizedJob(response.jobId, null, token).guestAccessToken)
    }

    @Test
    fun `authenticated-triggered job has no guest access token`() {
        val userId = UUID.randomUUID()
        val response = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest(), userId)

        assertNull(response.guestAccessToken)
        assertEquals(response.jobId, service.getAuthorizedJob(response.jobId, userId, null).jobId)
    }

    @Test
    fun `guest job is readable and cancellable only with its token`() {
        val job = service.createRunningJob(testAccount, guestAccessToken = "guest-secret")

        assertThrows(UnauthenticatedException::class.java) { service.getAuthorizedJob(job.jobId, null, null) }
        assertThrows(UnauthenticatedException::class.java) { service.getAuthorizedJob(job.jobId, null, "wrong") }
        assertThrows(ForbiddenAccountException::class.java) {
            service.getAuthorizedJob(job.jobId, UUID.randomUUID(), null)
        }
        assertThrows(UnauthenticatedException::class.java) { service.cancelAuthorizedJob(job.jobId, null, "wrong") }
        assertEquals(DiscoveryJobStatus.PROCESSING.name, service.getJob(job.jobId)?.status)

        assertEquals(DiscoveryJobStatus.PROCESSING.name, service.getAuthorizedJob(job.jobId, null, "guest-secret").status)
        // A guest who signs in mid-run keeps access through the token.
        assertEquals(
            DiscoveryJobStatus.CANCELLED.name,
            service.cancelAuthorizedJob(job.jobId, UUID.randomUUID(), "guest-secret").status,
        )
    }

    @Test
    fun `authenticated job is restricted to its initiator even for other users connected to the account`() {
        val initiator = UUID.randomUUID()
        val otherConnectedUser = UUID.randomUUID()
        val job = service.createRunningJob(testAccount, initiatorUserId = initiator)

        assertThrows(UnauthenticatedException::class.java) { service.getAuthorizedJob(job.jobId, null, null) }
        assertThrows(ForbiddenAccountException::class.java) { service.getAuthorizedJob(job.jobId, otherConnectedUser, null) }
        assertThrows(ForbiddenAccountException::class.java) { service.cancelAuthorizedJob(job.jobId, otherConnectedUser, null) }
        assertEquals(DiscoveryJobStatus.PROCESSING.name, service.getJob(job.jobId)?.status)

        assertEquals(DiscoveryJobStatus.CANCELLED.name, service.cancelAuthorizedJob(job.jobId, initiator, null).status)
        assertEquals(DiscoveryJobStatus.CANCELLED.name, service.cancelAuthorizedJob(job.jobId, initiator, null).status)
    }

    @Test
    fun `authorized job lookups report unknown jobs as not found`() {
        assertThrows(NoSuchElementException::class.java) { service.getAuthorizedJob(UUID.randomUUID(), UUID.randomUUID(), null) }
    }

    @Test
    fun `a guest token only authorizes its own job`() {
        val jobA = service.createRunningJob(testAccount, guestAccessToken = "token-a")
        val otherAccount = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "other")
        val jobB = service.createRunningJob(otherAccount, guestAccessToken = "token-b")

        assertThrows(UnauthenticatedException::class.java) { service.getAuthorizedJob(jobB.jobId, null, "token-a") }
        assertThrows(UnauthenticatedException::class.java) { service.cancelAuthorizedJob(jobB.jobId, null, "token-a") }
        assertEquals(DiscoveryJobStatus.PROCESSING.name, service.getJob(jobB.jobId)?.status)
        assertEquals(jobA.jobId, service.getAuthorizedJob(jobA.jobId, null, "token-a").jobId)
    }

    @Test
    fun `a signed-in non-initiator with a wrong token is forbidden`() {
        val job = service.createRunningJob(testAccount, guestAccessToken = "right")

        assertThrows(ForbiddenAccountException::class.java) {
            service.getAuthorizedJob(job.jobId, UUID.randomUUID(), "wrong")
        }
    }

    @Test
    fun `without a session a missing job is indistinguishable from a wrong token`() {
        assertThrows(UnauthenticatedException::class.java) { service.getAuthorizedJob(UUID.randomUUID(), null, "any") }
        assertThrows(UnauthenticatedException::class.java) { service.cancelAuthorizedJob(UUID.randomUUID(), null, "any") }
    }

    @Test
    fun `the connected owner can observe and cancel a guest-started job on their account`() {
        val owner = UUID.randomUUID()
        val job = service.createRunningJob(testAccount, guestAccessToken = "guest")
        val ownsTestAccount: (UUID) -> Boolean = { it == testAccount.id }

        assertThrows(ForbiddenAccountException::class.java) {
            service.cancelAuthorizedJob(job.jobId, UUID.randomUUID(), null) { false }
        }
        assertEquals(job.jobId, service.getAuthorizedJob(job.jobId, owner, null, ownsTestAccount).jobId)
        assertEquals(DiscoveryJobStatus.CANCELLED.name, service.cancelAuthorizedJob(job.jobId, owner, null, ownsTestAccount).status)
    }

    @Test
    fun `account ownership does not grant access to another user's signed-in job`() {
        val job = service.createRunningJob(testAccount, initiatorUserId = UUID.randomUUID())

        assertThrows(ForbiddenAccountException::class.java) {
            service.cancelAuthorizedJob(job.jobId, UUID.randomUUID(), null) { true }
        }
        assertEquals(DiscoveryJobStatus.PROCESSING.name, service.getJob(job.jobId)?.status)
    }

    @Test
    fun `a signed-in owner starting discovery pre-empts an active guest job`() {
        val guestJob = service.createRunningJob(testAccount, guestAccessToken = "guest")

        val ownerJob = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest(), UUID.randomUUID())

        assertEquals(DiscoveryJobStatus.CANCELLED.name, service.getJob(guestJob.jobId)?.status)
        assertTrue(ownerJob.jobId != guestJob.jobId)
    }

    @Test
    fun `a guest cannot pre-empt another active job`() {
        service.createRunningJob(testAccount, initiatorUserId = UUID.randomUUID())
        assertThrows(DiscoveryJobConflictException::class.java) {
            service.triggerDiscovery(testAccount, RecurringDiscoveryRequest())
        }
        val guestAccount = ChessAccount(id = UUID.randomUUID(), platform = "CHESS_COM", username = "guest-target")
        service.createRunningJob(guestAccount, guestAccessToken = "first-guest")
        assertThrows(DiscoveryJobConflictException::class.java) {
            service.triggerDiscovery(guestAccount, RecurringDiscoveryRequest())
        }
    }

    @Test
    fun `job state and start response never print the guest token`() {
        val response = service.triggerDiscovery(testAccount, RecurringDiscoveryRequest())
        val token = requireNotNull(response.guestAccessToken)

        assertFalse(response.toString().contains(token))
        assertFalse(service.createRunningJob(testAccount, guestAccessToken = "secret-value").toString().contains("secret-value"))
    }
}
