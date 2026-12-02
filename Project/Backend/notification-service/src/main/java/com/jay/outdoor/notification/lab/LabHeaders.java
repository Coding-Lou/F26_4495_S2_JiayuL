package com.jay.outdoor.notification.lab;

/** Header names that mark lab traffic. Only records carrying {@link #SYNTHETIC} may be replayed. */
public final class LabHeaders {

    public static final String SYNTHETIC = "x-lab-synthetic";
    public static final String REPLAYED_FROM = "x-lab-replayed-from";

    private LabHeaders() {
    }
}
