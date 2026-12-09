import 'package:flutter_test/flutter_test.dart';
import 'package:erp_kayan/pos/pos_delta.dart';

/// Folding a delta into the catalogue the till already holds.
///
/// A wrong merge here is a wrong price on the screen or a withdrawn item still
/// being sold, so each case is spelled out rather than assumed.
void main() {
  Map<String, dynamic> catalogue() => <String, dynamic>{
        'rev': '7',
        'items': <dynamic>[
          {'id': 'i1', 'code': 'TEA', 'salePrice': '10.0000'},
          {'id': 'i2', 'code': 'COF', 'salePrice': '20.0000'},
        ],
        'stock': <dynamic>[
          {'itemId': 'i1', 'quantity': '5.0000'},
          {'itemId': 'i2', 'quantity': '9.0000'},
        ],
        'customers': <dynamic>[
          {'id': 'c1', 'code': 'C-POS'},
        ],
        'canSeeCompanyWarehouses': false,
      };

  test('a price change replaces that one item and leaves the rest alone', () {
    final next = applyPosDelta(catalogue(), <String, dynamic>{
      'rev': '8',
      'items': <dynamic>[
        {'id': 'i1', 'code': 'TEA', 'salePrice': '12.0000'},
      ],
      'stock': <dynamic>[],
      'customers': <dynamic>[],
      'deleted': <dynamic>[],
    });

    final items = next['items'] as List<dynamic>;
    expect(items, hasLength(2));
    expect(items[0]['salePrice'], '12.0000');
    expect(items[1]['salePrice'], '20.0000');
    expect(next['rev'], '8');
  });

  test('an item the office added appears, and keeps its place after the others', () {
    final next = applyPosDelta(catalogue(), <String, dynamic>{
      'rev': '8',
      'items': <dynamic>[
        {'id': 'i3', 'code': 'WAT', 'salePrice': '5.0000'},
      ],
    });

    final items = next['items'] as List<dynamic>;
    expect(items.map((row) => row['id']), <String>['i1', 'i2', 'i3']);
  });

  test('a deleted item leaves the catalogue and its shelf row goes with it', () {
    final next = applyPosDelta(catalogue(), <String, dynamic>{
      'rev': '9',
      'deleted': <dynamic>[
        {'entity': 'item', 'id': 'i2'},
      ],
    });

    final items = next['items'] as List<dynamic>;
    final stock = next['stock'] as List<dynamic>;
    expect(items.map((row) => row['id']), <String>['i1']);
    expect(stock.map((row) => row['itemId']), <String>['i1']);
  });

  test('the shelf is folded by item, not by an id of its own', () {
    final next = applyPosDelta(catalogue(), <String, dynamic>{
      'rev': '10',
      'stock': <dynamic>[
        {'itemId': 'i1', 'quantity': '3.0000'},
      ],
    });

    final stock = next['stock'] as List<dynamic>;
    expect(stock, hasLength(2));
    expect(stock[0]['quantity'], '3.0000');
    expect(stock[1]['quantity'], '9.0000');
  });

  test('the grant that decides what the till may do follows the office', () {
    final granted = applyPosDelta(catalogue(), <String, dynamic>{
      'rev': '11',
      'canSeeCompanyWarehouses': true,
    });
    expect(granted['canSeeCompanyWarehouses'], isTrue);

    // A delta that does not mention the grants leaves the old answer standing.
    final untouched = applyPosDelta(granted, <String, dynamic>{'rev': '12'});
    expect(untouched['canSeeCompanyWarehouses'], isTrue);
  });

  test('a delta that says nothing about a list keeps that list as it was', () {
    final next = applyPosDelta(catalogue(), <String, dynamic>{'rev': '13'});
    expect((next['items'] as List<dynamic>), hasLength(2));
    expect((next['customers'] as List<dynamic>), hasLength(1));
    expect(next['rev'], '13');
  });
}
