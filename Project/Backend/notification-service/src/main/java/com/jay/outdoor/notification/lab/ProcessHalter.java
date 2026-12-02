package com.jay.outdoor.notification.lab;

/**
 * Ends the process abruptly for the crash fault modes. The production implementation calls
 * {@link Runtime#halt(int)}: no shutdown hooks, no transaction rollback code, no Kafka offset
 * commit, exactly like a killed container. It is an interface only so that the test suite can
 * observe the call without killing the test JVM.
 */
public interface ProcessHalter {

    void halt(int status);

    ProcessHalter RUNTIME = status -> Runtime.getRuntime().halt(status);
}
