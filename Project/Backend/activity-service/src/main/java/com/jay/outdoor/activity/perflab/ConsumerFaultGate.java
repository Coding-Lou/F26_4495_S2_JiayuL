package com.jay.outdoor.activity.perflab;

/**
 * Seam between the registration consumer and the test-only fault switch. The consumer asks for the
 * current mode at the start of each poll; without the lab (the default) no implementation exists
 * and the consumer never calls it.
 */
public interface ConsumerFaultGate {

    ConsumerFaultMode mode();
}
