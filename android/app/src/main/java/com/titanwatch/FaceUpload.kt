package com.titanwatch

import android.annotation.SuppressLint
import android.bluetooth.BluetoothDevice
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCallback
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattDescriptor
import android.bluetooth.BluetoothProfile
import android.content.Context
import android.os.Build
import java.io.File
import java.util.UUID
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * Sends a custom watch face over the Apollo DFU service.
 *
 * A port of the original app's `OtaApolloCommand` and `OtaService`. The watch
 * exposes `00001530-...` only once it has been told to expect a face and has
 * rebooted into its bootloader; this class connects to it there and streams
 * the image.
 *
 * **This is the operation that can leave the watch unusable.** It is the same
 * service and the same packet grammar a firmware flash uses, and the official
 * app that would normally recover a failed flash no longer works. Nothing here
 * runs unless the user has confirmed it.
 *
 * One thing worth knowing before trusting this code: the original app's own
 * upload could never have run. It passes `getDfuName()` - an advertising name
 * like `42#_0384` - to `getRemoteDevice`, which takes a MAC and throws on
 * anything else, into a bare `catch (Exception unused)`. So the sequence below
 * is transcribed from a conversation that was only ever read, never heard.
 */
class FaceUpload(private val context: Context) {

    companion object {
        private val DFU_SERVICE: UUID =
            UUID.fromString("00001530-0000-1000-8000-00805f9b34fb")
        private val DFU_1531: UUID =
            UUID.fromString("00001531-0000-1000-8000-00805f9b34fb")
        private val DFU_1532: UUID =
            UUID.fromString("00001532-0000-1000-8000-00805f9b34fb")
        private val CCCD: UUID =
            UUID.fromString("00002902-0000-1000-8000-00805f9b34fb")

        private const val UPDATE_TYPE_PICTURE = 4
        private const val PACKAGE_COUNT = 10
        private const val CHUNK = 200
        private const val PAGE = 2048
        private const val ATT = 20

        /** How long to wait for the watch to answer one packet. */
        private const val REPLY_TIMEOUT_MS = 10_000L

        /**
         * Where the payload is split.
         *
         * Not a flat 200-byte split: each 2048-byte flash page goes out as ten
         * 200-byte packets and one of 48 (10*200 + 48 = 2048), and only the
         * leftover tail splits at a plain 200. Put the page boundaries in the
         * wrong place and the watch stores a corrupt image rather than
         * refusing one, which is the worse failure.
         */
        fun chunkOffsets(length: Int): List<Int> {
            val offsets = sortedSetOf(0)
            val pages = length / PAGE
            var pos = 0
            repeat(pages) {
                for (i in 0..PACKAGE_COUNT) {
                    pos += if (i == PACKAGE_COUNT) 48 else CHUNK
                    offsets.add(pos)
                }
            }
            val tail = length % PAGE
            if (tail > CHUNK) {
                var i = CHUNK
                while (i < tail) {
                    offsets.add(pages * PAGE + i)
                    i += CHUNK
                }
            }
            offsets.remove(length)
            return offsets.toList()
        }

        private fun le32(value: Int) = byteArrayOf(
            (value and 0xFF).toByte(),
            ((value shr 8) and 0xFF).toByte(),
            ((value shr 16) and 0xFF).toByte(),
            ((value shr 24) and 0xFF).toByte(),
        )

        private fun crcLe(data: ByteArray): ByteArray {
            val crc = PhotoFace.crc16(data)
            return byteArrayOf((crc and 0xFF).toByte(), ((crc shr 8) and 0xFF).toByte())
        }

        /** One DFU command. `control` picks 1531 over 1532. */
        class Packet(val data: ByteArray, val control: Boolean, val note: String)

        /**
         * The whole command list, in send order. `address` and `slot` are the
         * watch's own answer to the `0x20` get - not ours to choose.
         */
        fun buildPackets(blob: ByteArray, address: Int, slot: Int): List<Packet> {
            val header = crcLe(blob) + byteArrayOf((slot and 0xFF).toByte()) +
                "UFACE".toByteArray(Charsets.US_ASCII)
            require(header.size == 8) { "header must be 8 bytes" }

            val payload = blob + header
            val total = blob.size + 8
            val set = byteArrayOf(0x02, UPDATE_TYPE_PICTURE.toByte()) +
                le32(address) + le32(total) + crcLe(payload) + byteArrayOf(0, 0) +
                byteArrayOf(PACKAGE_COUNT.toByte())
            require(set.size == 15) { "set command must be 15 bytes" }

            val packets = mutableListOf(
                Packet(byteArrayOf(0x10, 0x02), true, "BLUETOOTH_PARAM"),
                Packet(byteArrayOf(0x01) + le32(total), true, "INIT"),
                Packet(set, true, "SET"),
            )
            val offsets = chunkOffsets(payload.size)
            for (i in offsets.indices) {
                val start = offsets[i]
                val end = if (i + 1 < offsets.size) offsets[i + 1] else payload.size
                packets.add(Packet(payload.copyOfRange(start, end), false, "DATA"))
            }
            packets.add(Packet(byteArrayOf(0x04), true, "CRC"))
            packets.add(Packet(byteArrayOf(0x05), true, "REBOOT"))
            return packets
        }
    }

    private val notifications = LinkedBlockingQueue<ByteArray>()
    private val writes = LinkedBlockingQueue<Int>()
    private val connected = LinkedBlockingQueue<Int>()
    private val ready = LinkedBlockingQueue<Int>()
    private var gatt: BluetoothGatt? = null

    private val callback = object : BluetoothGattCallback() {
        override fun onConnectionStateChange(g: BluetoothGatt, status: Int, newState: Int) {
            if (newState == BluetoothProfile.STATE_CONNECTED) {
                connected.offer(0)
            } else if (newState == BluetoothProfile.STATE_DISCONNECTED) {
                connected.offer(-1)
            }
        }

        override fun onServicesDiscovered(g: BluetoothGatt, status: Int) {
            ready.offer(status)
        }

        override fun onDescriptorWrite(
            g: BluetoothGatt,
            descriptor: BluetoothGattDescriptor,
            status: Int,
        ) {
            ready.offer(status)
        }

        override fun onCharacteristicWrite(
            g: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            status: Int,
        ) {
            writes.offer(status)
        }

        @Deprecated("Deprecated in Java")
        override fun onCharacteristicChanged(
            g: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
        ) {
            @Suppress("DEPRECATION")
            characteristic.value?.let { notifications.offer(it.copyOf()) }
        }

        override fun onCharacteristicChanged(
            g: BluetoothGatt,
            characteristic: BluetoothGattCharacteristic,
            value: ByteArray,
        ) {
            notifications.offer(value.copyOf())
        }
    }

    /**
     * Run the transfer. Blocking, so call it off the main thread.
     *
     * `onProgress(sent, total)` is called as packets are acknowledged.
     * Returns null on success, or a human-readable reason on failure.
     */
    @SuppressLint("MissingPermission")
    fun send(
        address: String,
        facePath: String,
        flashAddress: Int,
        slot: Int,
        onProgress: (Int, Int) -> Unit,
    ): String? {
        val blob = File(facePath).readBytes()
        if (blob.size != 180_000) {
            return "face file is ${blob.size} bytes, expected 180,000"
        }
        val packets = buildPackets(blob, flashAddress, slot)

        val manager = context.getSystemService(Context.BLUETOOTH_SERVICE)
            as? android.bluetooth.BluetoothManager
            ?: return "no Bluetooth service"
        val adapter = manager.adapter ?: return "no Bluetooth adapter"
        val device = findBootloader(adapter, address, 90_000L)
            ?: return "the watch did not come up as a bootloader " +
                "(looked for P01B_* at ${bootloaderAddress(address)}). It " +
                "returns to normal by itself within a couple of minutes."

        notifications.clear()
        writes.clear()
        connected.clear()
        ready.clear()

        // Pin the transport to LE. The default picks by device type, and a
        // bootloader that advertises differently from the watch can otherwise
        // be opened as BR/EDR and fail in a way that looks like a bad address.
        gatt = device.connectGatt(
            context, false, callback, BluetoothDevice.TRANSPORT_LE,
        )
        try {
            if (connected.poll(20, TimeUnit.SECONDS) != 0) {
                return "the watch did not accept a bootloader connection"
            }
            // ~9,000 small writes: a short connection interval is the
            // difference between a couple of minutes and a quarter of an hour.
            gatt?.requestConnectionPriority(BluetoothGatt.CONNECTION_PRIORITY_HIGH)
            gatt?.discoverServices()
            if (ready.poll(20, TimeUnit.SECONDS) != BluetoothGatt.GATT_SUCCESS) {
                return "service discovery failed"
            }

            val service = gatt?.getService(DFU_SERVICE)
                ?: return "this device does not expose the DFU service - " +
                    "stopping rather than guessing"
            val control = service.getCharacteristic(DFU_1531)
                ?: return "no 1531 characteristic"
            val bulk = service.getCharacteristic(DFU_1532)
                ?: return "no 1532 characteristic"

            gatt?.setCharacteristicNotification(control, true)
            val cccd = control.getDescriptor(CCCD) ?: return "no CCCD on 1531"
            writeDescriptor(cccd)
            if (ready.poll(10, TimeUnit.SECONDS) != BluetoothGatt.GATT_SUCCESS) {
                return "could not subscribe to 1531"
            }

            // The bootloader's 1531 is read / write-without-response / notify.
            // Forcing a write *request* there is answered with "Request Not
            // Supported" - that is what stopped the first real transfer. Take
            // the write type from what the characteristic actually offers.
            val controlWantsResponse =
                (control.properties and BluetoothGattCharacteristic.PROPERTY_WRITE) != 0

            var done = 0
            for (packet in packets) {
                notifications.clear()
                if (packet.control) {
                    writeChar(control, packet.data, withResponse = controlWantsResponse)
                    if (writes.poll(10, TimeUnit.SECONDS) == null) {
                        return "write of ${packet.note} was not confirmed"
                    }
                } else {
                    var off = 0
                    while (off < packet.data.size) {
                        val end = minOf(off + ATT, packet.data.size)
                        writeChar(bulk, packet.data.copyOfRange(off, end),
                            withResponse = false)
                        if (writes.poll(10, TimeUnit.SECONDS) == null) {
                            return "a data write was not confirmed"
                        }
                        off = end
                    }
                }

                // The bluetooth-parameter packet is the one command the watch
                // does not answer; the original app simply pauses after it.
                if (packet.note == "BLUETOOTH_PARAM") {
                    Thread.sleep(500)
                    done++
                    continue
                }

                val reply = notifications.poll(REPLY_TIMEOUT_MS, TimeUnit.MILLISECONDS)
                    ?: return "no reply to ${packet.note}"

                if (packet.note == "REBOOT") {
                    onProgress(packets.size, packets.size)
                    return null
                }
                if (reply.size < 2 || reply[1].toInt() != 1) {
                    return "${packet.note} rejected: " +
                        reply.joinToString(" ") { "%02x".format(it) }
                }
                done++
                if (done % 10 == 0) onProgress(done, packets.size)
            }
            return null
        } catch (e: Exception) {
            return e.message ?: e.toString()
        } finally {
            try {
                gatt?.disconnect()
                gatt?.close()
            } catch (_: Exception) {
            }
            gatt = null
        }
    }

    /**
     * The address the bootloader advertises from: the watch's own address
     * with each of the last three bytes one higher (20:84:27 -> 21:85:28),
     * as observed on the real hardware.
     */
    fun bootloaderAddress(watchAddress: String): String {
        val parts = watchAddress.uppercase().split(":").toMutableList()
        if (parts.size != 6) return watchAddress
        for (i in 3..5) {
            parts[i] = "%02X".format((parts[i].toInt(16) + 1) and 0xFF)
        }
        return parts.joinToString(":")
    }

    /**
     * Scan until the bootloader shows up.
     *
     * It does not appear where the watch was: it advertises as `P01B_xxxx`
     * from a different address. Matching only the watch's own address is
     * exactly why every early attempt "found nothing" while the bootloader
     * was sitting on the air the whole time. Accept the predicted address,
     * the P01B name, or anything advertising the DFU service.
     */
    @SuppressLint("MissingPermission")
    private fun findBootloader(
        adapter: android.bluetooth.BluetoothAdapter,
        watchAddress: String,
        timeoutMs: Long,
    ): BluetoothDevice? {
        val scanner = adapter.bluetoothLeScanner ?: return null
        val expected = bootloaderAddress(watchAddress)
        val found = LinkedBlockingQueue<BluetoothDevice>()
        val dfuUuid = android.os.ParcelUuid(DFU_SERVICE)

        val scanCallback = object : android.bluetooth.le.ScanCallback() {
            override fun onScanResult(
                callbackType: Int,
                result: android.bluetooth.le.ScanResult,
            ) {
                val device = result.device ?: return
                val name = result.scanRecord?.deviceName ?: device.name ?: ""
                val uuids = result.scanRecord?.serviceUuids ?: emptyList()
                if (device.address.equals(expected, ignoreCase = true) ||
                    name.uppercase().startsWith("P01B") ||
                    uuids.contains(dfuUuid)
                ) {
                    found.offer(device)
                }
            }
        }
        val settings = android.bluetooth.le.ScanSettings.Builder()
            .setScanMode(android.bluetooth.le.ScanSettings.SCAN_MODE_LOW_LATENCY)
            .build()
        scanner.startScan(null, settings, scanCallback)
        return try {
            found.poll(timeoutMs, TimeUnit.MILLISECONDS)
        } finally {
            try {
                scanner.stopScan(scanCallback)
            } catch (_: Exception) {
            }
            // Give the stack a moment between stopping the scan and
            // connecting; some Android builds fail the connect otherwise.
            Thread.sleep(300)
        }
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun writeChar(
        characteristic: BluetoothGattCharacteristic,
        data: ByteArray,
        withResponse: Boolean,
    ) {
        val type = if (withResponse) {
            BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT
        } else {
            BluetoothGattCharacteristic.WRITE_TYPE_NO_RESPONSE
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            gatt?.writeCharacteristic(characteristic, data, type)
        } else {
            characteristic.writeType = type
            characteristic.value = data
            gatt?.writeCharacteristic(characteristic)
        }
    }

    @SuppressLint("MissingPermission")
    @Suppress("DEPRECATION")
    private fun writeDescriptor(descriptor: BluetoothGattDescriptor) {
        val value = BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            gatt?.writeDescriptor(descriptor, value)
        } else {
            descriptor.value = value
            gatt?.writeDescriptor(descriptor)
        }
    }
}
