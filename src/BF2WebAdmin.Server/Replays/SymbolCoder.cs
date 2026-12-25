using System.Numerics;

namespace BF2WebAdmin.Server.Replays;

/// <summary>An adaptive probability of a 0 bit: the mean of a fast and a slow estimate, 16 bits each.</summary>
public struct Prob
{
    private ushort _fast, _slow;

    public static Prob Even => new() { _fast = 0x8000, _slow = 0x8000 };

    /// <summary>12 bits, never 0 or 4096.</summary>
    public readonly uint Zero => Math.Clamp((uint)(_fast + _slow) >> 5, 1, 4095);

    public void Update(int bit)
    {
        if (bit == 0)
        {
            _fast += (ushort)((0xFFFF - _fast) >> 4);
            _slow += (ushort)((0xFFFF - _slow) >> 7);
        }
        else
        {
            _fast -= (ushort)(_fast >> 4);
            _slow -= (ushort)(_slow >> 7);
        }
    }
}

/// <summary>
/// The replay file's entropy coder: an adaptive binary range coder (as LZMA's) with the integers and columns built on
/// it. Encoding and decoding run the same code: every method takes the value to encode and returns the value coded, and a
/// decoder ignores what it is given. src/replay/format.ts in the web UI is the other decoder.
/// </summary>
public abstract class SymbolCoder
{
    public abstract int Bit(ref Prob p, int bit);

    /// <summary>Bits that are as good as random, highest first.</summary>
    public abstract uint Raw(uint value, int bits);

    /// <summary>
    /// A signed integer near 0: a zero flag, the sign, the bit length in unary and the bits under the leading one (the top
    /// two adaptive). <paramref name="context"/> 0..15 says how large the last ones were.
    /// </summary>
    public int Signed(IntModel m, int context, int value)
    {
        if (Bit(ref m.Zero[context], value == 0 ? 0 : 1) == 0)
        {
            m.LastSign = 0;
            return 0;
        }

        var negative = Bit(ref m.Sign[m.LastSign], value < 0 ? 1 : 0);
        m.LastSign = 1 + negative;
        var magnitude = (uint)Math.Abs((long)value);
        var length = value == 0 ? 0 : 32 - BitOperations.LeadingZeroCount(magnitude);
        var n = 1;
        while (n < 32 && Bit(ref m.Length[context * 32 + n], length > n ? 1 : 0) == 1)
            n++;

        var result = 1u;
        var below = n - 1;
        var prefix = 1;
        for (var i = 0; i < 2 && below > 0; i++)
        {
            below--;
            var bit = Bit(ref m.Top[n * 4 + prefix], (int)(magnitude >> below) & 1);
            result = result << 1 | (uint)bit;
            prefix = prefix << 1 | bit;
        }

        if (below > 0)
            result = result << below | Raw(magnitude & ((1u << below) - 1), below);
        return negative == 1 ? (int)-(long)result : (int)result;
    }

    public int Unsigned(IntModel m, int value) => Signed(m, 0, value);

    /// <summary>
    /// A column of integers over a track's samples, as the errors of a prediction: the last value, or the line or the
    /// parabola through the last two or three, whichever the encoder finds smallest. How large the last errors were
    /// chooses the context. The column's length is known to both sides.
    /// </summary>
    public void Column(IntModel m, int[] v)
    {
        var order = 0;
        if (this is RangeEncoder)
            order = BestOrder(v);
        order = (int)Raw((uint)order, 2);

        // Order 0: every value is the first one
        if (order == 0)
        {
            if (v.Length > 0)
                Array.Fill(v, Signed(m, 15, v[0]));
            return;
        }

        var activity = 0;
        m.LastSign = 0;
        for (var i = 0; i < v.Length; i++)
        {
            var prediction = Predict(v, i, order);
            var error = Signed(m, i == 0 ? 15 : Context(activity), unchecked(v[i] - prediction));
            v[i] = unchecked(prediction + error);
            if (i >= order)
                activity += ((int)Math.Min(Math.Abs((long)error), 1 << 20) * 16 - activity) >> 2;
        }
    }

    private static int Context(int activity) => Math.Min(32 - BitOperations.LeadingZeroCount((uint)activity), 14);

    private static int Predict(int[] v, int i, int order) => unchecked(Math.Min(i, order) switch
    {
        0 => 0,
        1 => v[i - 1],
        2 => 2 * v[i - 1] - v[i - 2],
        _ => 3 * v[i - 1] - 3 * v[i - 2] + v[i - 3],
    });

    private static int BestOrder(int[] v)
    {
        if (!v.AsSpan().ContainsAnyExcept(v.Length > 0 ? v[0] : 0))
            return 0;

        var best = 1;
        var bestCost = double.MaxValue;
        for (var order = 1; order <= 3; order++)
        {
            var cost = 0.0;
            for (var i = 1; i < v.Length; i++)
                cost += Math.Log2(1 + Math.Abs((double)v[i] - Predict(v, i, order)));
            if (cost < bestCost)
                (best, bestCost) = (order, cost);
        }

        return best;
    }
}

/// <summary>The probabilities of one kind of integer.</summary>
public sealed class IntModel
{
    public readonly Prob[] Zero = Make(16);
    public readonly Prob[] Sign = Make(3);
    public readonly Prob[] Length = Make(16 * 32);
    public readonly Prob[] Top = Make(33 * 4);
    /// <summary>0 the last value was zero, 1 positive, 2 negative.</summary>
    public int LastSign;

    private static Prob[] Make(int n)
    {
        var probs = new Prob[n];
        Array.Fill(probs, Prob.Even);
        return probs;
    }
}

public sealed class RangeEncoder : SymbolCoder
{
    private readonly MemoryStream _out = new();
    private ulong _low;
    private uint _range = uint.MaxValue;
    private byte _cache;
    private long _pending = 1;

    public override int Bit(ref Prob p, int bit)
    {
        var bound = (_range >> 12) * p.Zero;
        if (bit == 0)
        {
            _range = bound;
        }
        else
        {
            _low += bound;
            _range -= bound;
        }

        p.Update(bit);
        Normalize();
        return bit;
    }

    public override uint Raw(uint value, int bits)
    {
        for (var i = bits - 1; i >= 0; i--)
        {
            _range >>= 1;
            if ((value >> i & 1) != 0)
                _low += _range;
            Normalize();
        }

        return value;
    }

    private void Normalize()
    {
        while (_range < 1 << 24)
        {
            _range <<= 8;
            ShiftLow();
        }
    }

    // A carry can still reach the bytes that are held back: the last one written and the 0xFF after it
    private void ShiftLow()
    {
        if (_low < 0xFF000000 || _low > uint.MaxValue)
        {
            var carry = (byte)(_low >> 32);
            do
            {
                _out.WriteByte((byte)(_cache + carry));
                _cache = 0xFF;
            } while (--_pending != 0);
            _cache = (byte)(_low >> 24);
        }

        _pending++;
        _low = (_low & 0x00FFFFFF) << 8;
    }

    public byte[] Finish()
    {
        for (var i = 0; i < 5; i++)
            ShiftLow();
        return _out.ToArray();
    }
}

public sealed class RangeDecoder : SymbolCoder
{
    private readonly ReadOnlyMemory<byte> _data;
    private int _at = 1; // The encoder's first byte is always 0
    private uint _range = uint.MaxValue;
    private uint _code;

    public RangeDecoder(ReadOnlyMemory<byte> data)
    {
        _data = data;
        for (var i = 0; i < 4; i++)
            _code = _code << 8 | Next();
    }

    private byte Next() => _at < _data.Length ? _data.Span[_at++] : throw new InvalidDataException("The replay segment ends early");

    public override int Bit(ref Prob p, int bit)
    {
        var bound = (_range >> 12) * p.Zero;
        if (_code < bound)
        {
            _range = bound;
            bit = 0;
        }
        else
        {
            _code -= bound;
            _range -= bound;
            bit = 1;
        }

        p.Update(bit);
        Normalize();
        return bit;
    }

    public override uint Raw(uint value, int bits)
    {
        value = 0;
        for (var i = 0; i < bits; i++)
        {
            _range >>= 1;
            var bit = _code >= _range ? 1u : 0u;
            if (bit == 1)
                _code -= _range;
            value = value << 1 | bit;
            Normalize();
        }

        return value;
    }

    private void Normalize()
    {
        while (_range < 1 << 24)
        {
            _range <<= 8;
            _code = _code << 8 | Next();
        }
    }
}
