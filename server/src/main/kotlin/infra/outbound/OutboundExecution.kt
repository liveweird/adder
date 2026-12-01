package ch.nokillswit.infra.outbound

import java.net.InetAddress
import java.net.Proxy
import java.net.Socket
import java.net.SocketException
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.FutureTask
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadPoolExecutor
import javax.net.SocketFactory
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.suspendCancellableCoroutine

/** Runs one blocking exchange on the caller's bounded pool, cancelling its I/O and work on coroutine cancellation. */
internal suspend fun <T> ExecutorService.awaitBounded(onCancel: () -> Unit, block: () -> T): T =
    suspendCancellableCoroutine { continuation ->
        val task = object : FutureTask<T>(block) {
            override fun done() {
                if (!continuation.isActive) return
                try {
                    continuation.resume(get())
                } catch (_: java.util.concurrent.CancellationException) {
                    return
                } catch (cause: ExecutionException) {
                    continuation.resumeWithException(cause.cause ?: cause)
                } catch (cause: InterruptedException) {
                    Thread.currentThread().interrupt()
                    continuation.resumeWithException(cause)
                }
            }
        }
        continuation.invokeOnCancellation {
            onCancel()
            task.cancel(true)
            (this as? ThreadPoolExecutor)?.remove(task)
        }
        try {
            execute(task)
        } catch (cause: RejectedExecutionException) {
            task.cancel(true)
            if (continuation.isActive) continuation.resumeWithException(cause)
        }
    }

/** Opens the direct socket used by a separately validated outbound destination. */
internal object DirectSocketFactory : SocketFactory() {
    override fun createSocket(): Socket = Socket(Proxy.NO_PROXY)
    override fun createSocket(host: String, port: Int): Socket = unsupported()
    override fun createSocket(host: String, port: Int, localHost: InetAddress, localPort: Int): Socket = unsupported()
    override fun createSocket(host: InetAddress, port: Int): Socket = unsupported()
    override fun createSocket(host: InetAddress, port: Int, localHost: InetAddress, localPort: Int): Socket = unsupported()
    private fun unsupported(): Socket = throw SocketException("connected socket creation is disabled")
}
