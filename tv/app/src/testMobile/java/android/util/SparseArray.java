package android.util;

import java.util.ArrayList;
import java.util.TreeMap;

/** What Media3's own file readers keep their tracks in: unit tests run without Android's own */
public class SparseArray<E> implements Cloneable {
    private final TreeMap<Integer, E> all = new TreeMap<>();

    public SparseArray() {}
    public SparseArray(int size) {}
    public E get(int key) { return all.get(key); }
    public E get(int key, E other) { return all.getOrDefault(key, other); }
    public void put(int key, E value) { all.put(key, value); }
    public void append(int key, E value) { all.put(key, value); }
    public void remove(int key) { all.remove(key); }
    public void delete(int key) { all.remove(key); }
    public void clear() { all.clear(); }
    public int size() { return all.size(); }
    public int keyAt(int index) { return new ArrayList<>(all.keySet()).get(index); }
    public E valueAt(int index) { return new ArrayList<>(all.values()).get(index); }
    public int indexOfKey(int key) { return new ArrayList<>(all.keySet()).indexOf(key); }
}
